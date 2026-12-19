import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { McpEndpoint } from '../hub/schema'
import { connectMessagesClient } from './mcp-client'
import { createPgReader, PgReaderError, type PgReaderOptions } from './pg-reader'

export type HealthStatus = 'ok' | 'degraded' | 'down'

export type ComponentHealth = {
  component: string
  status: HealthStatus
  /** Only for probes that completed a round trip. */
  latencyMs?: number
  detail?: string
  /** Epoch ms of the newest heartbeat file write; heartbeats only. */
  beatAt?: number
}

/** A background job that proves it is alive by rewriting any of these files. */
export type Heartbeat = {
  name: string
  /** Absolute, or relative to the project root. */
  files: string[]
  freshMs?: number
  staleMs?: number
}

export type HealthOptions = {
  /** Project root: the MCP server's cwd and the base for heartbeat paths. */
  root: string
  mcp?: McpEndpoint
  postgres?: PgReaderOptions
  heartbeats?: Heartbeat[]
  timeoutMs?: number
}

type Verdict = Pick<ComponentHealth, 'status' | 'detail' | 'beatAt'>

// Leaves headroom under the 500ms budget for scheduling and cleanup.
const DEFAULT_DEADLINE_MS = 450
const SLOW_MS = 250
const DEFAULT_FRESH_MS = 150_000
const DEFAULT_STALE_MS = 600_000

// File mtimes work on every OS, unlike asking launchd or systemd.
async function mtimeOf(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).mtimeMs
  } catch {
    return undefined
  }
}

async function probeBeat(root: string, beat: Heartbeat): Promise<Verdict> {
  const { files, freshMs = DEFAULT_FRESH_MS, staleMs = DEFAULT_STALE_MS } = beat
  const times = await Promise.all(files.map((file) => mtimeOf(path.resolve(root, file))))
  const seen = times.filter((time) => time !== undefined)
  if (seen.length === 0) {
    return { status: 'down', detail: 'no heartbeat' }
  }
  const beatAt = Math.max(...seen)
  const age = Date.now() - beatAt
  if (age <= freshMs) {
    return { status: 'ok', beatAt }
  }
  return {
    beatAt,
    status: age <= staleMs ? 'degraded' : 'down',
    detail: `last heartbeat ${Math.round(age / 1000)}s ago`
  }
}

async function probePostgres(options: PgReaderOptions): Promise<Verdict> {
  const reader = await createPgReader(options)
  try {
    await reader.tickets(1)
    return { status: 'ok' }
  } finally {
    void reader.close().catch(() => {})
  }
}

// Connect only: calling a tool such as check_inbox would mark messages as read.
async function probeMcp(endpoint: McpEndpoint, cwd: string): Promise<Verdict> {
  const client = await connectMessagesClient(endpoint, { cwd })
  void client.close().catch(() => {})
  return { status: 'ok' }
}

async function measure(
  component: string,
  timeoutMs: number,
  probe: () => Promise<Verdict>,
  roundTrip = true
): Promise<ComponentHealth> {
  const started = performance.now()
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<Verdict>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'down', detail: 'timed out' }), timeoutMs)
  })
  // Error messages can quote DSNs or URLs with credentials, so only a driver code gets out.
  const guarded = probe().catch((error: unknown): Verdict => {
    const code = error instanceof PgReaderError ? error.code : undefined
    return { status: 'down', detail: code ? `error ${code}` : 'unreachable' }
  })
  const verdict = await Promise.race([guarded, deadline])
  clearTimeout(timer)
  if (!roundTrip || verdict.status === 'down') {
    return { ...verdict, component }
  }
  const latencyMs = Math.round(performance.now() - started)
  const status = verdict.status === 'ok' && latencyMs > SLOW_MS ? 'degraded' : verdict.status
  return { ...verdict, component, status, latencyMs }
}

/** Probes only what the project configures. */
export async function probeHealth(options: HealthOptions): Promise<ComponentHealth[]> {
  const { root, mcp, postgres, heartbeats = [], timeoutMs = DEFAULT_DEADLINE_MS } = options
  const probes: Promise<ComponentHealth>[] = []
  if (postgres) {
    probes.push(measure('postgres', timeoutMs, () => probePostgres(postgres)))
  }
  if (mcp) {
    probes.push(measure('mcp', timeoutMs, () => probeMcp(mcp, root)))
  }
  for (const beat of heartbeats) {
    probes.push(measure(beat.name, timeoutMs, () => probeBeat(root, beat), false))
  }
  return Promise.all(probes)
}
