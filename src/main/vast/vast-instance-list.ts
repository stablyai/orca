// Reads the user's rented Vast.ai instances. Read-only: nothing here rents, starts, stops or destroys.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  VastInstanceListResult,
  VastInstanceSshEndpoint,
  VastInstanceSummary
} from '#shared/vast/vast-instance-types'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'

const VAST_API_BASE_URL = 'https://console.vast.ai'
const PAGE_SIZE = 25
// 200 instances; a longer list reports itself truncated instead of paging without end.
const MAX_PAGES = 8
const TIMEOUT_MS = 15_000
// Vast answers 429 when one endpoint is called faster than its minimum interval, which paging does.
const RATE_LIMIT_WAITS_MS = [400, 1200, 3000]

const Page = lazyZodSchema(() =>
  z.object({
    instances: z.array(z.unknown()).nullish(),
    next_token: z.union([z.string(), z.number()]).nullish()
  })
)

const Instance = lazyZodSchema(() =>
  z.object({
    id: z.number().int(),
    label: z.string().nullish(),
    actual_status: z.string().nullish(),
    gpu_name: z.string().nullish(),
    num_gpus: z.number().nullish(),
    dph_total: z.number().nullish(),
    ssh_host: z.string().nullish(),
    ssh_port: z.union([z.number(), z.string()]).nullish(),
    public_ipaddr: z.string().nullish(),
    image_runtype: z.string().nullish(),
    ports: z.record(z.string(), z.unknown()).nullish()
  })
)

const PortMappings = lazyZodSchema(() =>
  z.array(z.object({ HostPort: z.union([z.string(), z.number()]).nullish() }))
)

type Fetch = MainHttpClient['fetch']

export type VastInstanceListOptions = {
  baseUrl?: string
  fetch?: Fetch
  wait?: (ms: number) => Promise<void>
}

// Why: the answer becomes an ssh destination, so it must not be able to read as an option or carry spaces.
const SSH_HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/

function sshHost(value: string | null | undefined): string | null {
  const host = value?.trim() ?? ''
  return SSH_HOST_PATTERN.test(host) ? host : null
}

function sshPort(value: unknown): number | null {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
    ? port
    : null
}

function directSshPort(ports: Record<string, unknown> | null | undefined): number | null {
  const mapped = PortMappings.safeParse(ports?.['22/tcp'])
  return mapped.success ? sshPort(mapped.data[0]?.HostPort) : null
}

/** The same choice `vastai ssh-url` makes: the machine's mapped port 22, else Vast's SSH proxy. */
function sshEndpoint(instance: z.infer<typeof Instance>): VastInstanceSshEndpoint | null {
  if (instance.actual_status !== 'running') {
    return null
  }
  const directPort = directSshPort(instance.ports)
  const directHost = sshHost(instance.public_ipaddr)
  if (directPort !== null && directHost !== null) {
    return { host: directHost, port: directPort, route: 'direct' }
  }
  const proxyHost = sshHost(instance.ssh_host)
  const proxyPort = sshPort(instance.ssh_port)
  if (proxyHost === null || proxyPort === null) {
    return null
  }
  // `vastai ssh-url` dials the next proxy port for Jupyter images; Vast's docs don't describe it.
  const port = instance.image_runtype?.includes('jupyter') ? proxyPort + 1 : proxyPort
  return port <= 65535 ? { host: proxyHost, port, route: 'proxy' } : null
}

function summarize(raw: unknown): VastInstanceSummary | null {
  const parsed = Instance.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const instance = parsed.data
  return {
    id: instance.id,
    label: instance.label?.trim() || null,
    status: instance.actual_status ?? null,
    gpuName: instance.gpu_name ?? null,
    gpuCount: instance.num_gpus ?? null,
    dollarsPerHour: instance.dph_total ?? null,
    ssh: sshEndpoint(instance)
  }
}

function pageUrl(baseUrl: string, afterToken: string | null): string {
  const query = new URLSearchParams({
    select_filters: '{}',
    order_by: JSON.stringify([{ col: 'id', dir: 'asc' }]),
    limit: String(PAGE_SIZE)
  })
  if (afterToken !== null) {
    query.set('after_token', afterToken)
  }
  return `${baseUrl.replace(/\/+$/, '')}/api/v1/instances/?${query.toString()}`
}

type PageAnswer =
  | { ok: true; instances: unknown[]; nextToken: string | null }
  | Extract<VastInstanceListResult, { ok: false }>

async function fetchPage(
  url: string,
  apiKey: string,
  fetchImpl: Fetch,
  wait: (ms: number) => Promise<void>
): Promise<PageAnswer> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response
    let text: string
    try {
      response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
        // Why: a redirect would carry the key to whichever host it names.
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      text = await response.text()
    } catch {
      return { ok: false, reason: 'unreachable' }
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'key-rejected' }
    }
    if (response.status === 429) {
      const delay = RATE_LIMIT_WAITS_MS[attempt]
      if (delay === undefined) {
        return { ok: false, reason: 'rate-limited' }
      }
      await wait(delay)
      continue
    }
    if (response.status >= 500) {
      return { ok: false, reason: 'unreachable' }
    }
    if (!response.ok) {
      return { ok: false, reason: 'unexpected-answer' }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return { ok: false, reason: 'unexpected-answer' }
    }
    const page = Page.safeParse(json)
    if (!page.success) {
      return { ok: false, reason: 'unexpected-answer' }
    }
    const next = page.data.next_token
    return {
      ok: true,
      instances: page.data.instances ?? [],
      nextToken: next === null || next === undefined || next === '' ? null : String(next)
    }
  }
}

export async function listVastInstances(
  apiKey: string,
  options: VastInstanceListOptions = {}
): Promise<VastInstanceListResult> {
  const baseUrl = options.baseUrl ?? VAST_API_BASE_URL
  const fetchImpl: Fetch = options.fetch ?? ((url, init) => getMainHttpClient().fetch(url, init))
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const instances: VastInstanceSummary[] = []
  let afterToken: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await fetchPage(pageUrl(baseUrl, afterToken), apiKey, fetchImpl, wait)
    if (!answer.ok) {
      return answer
    }
    for (const raw of answer.instances) {
      const summary = summarize(raw)
      if (summary) {
        instances.push(summary)
      }
    }
    // A token that doesn't advance would page the same rows until the cap.
    if (answer.nextToken === null || answer.nextToken === afterToken) {
      return { ok: true, instances, truncated: false }
    }
    afterToken = answer.nextToken
  }
  return { ok: true, instances, truncated: true }
}
