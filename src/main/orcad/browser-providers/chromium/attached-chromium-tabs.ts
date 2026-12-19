import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import type { CdpCommandSender } from '../../../browser/cdp/debugger/cdp-command-sender'
import { parseChromiumCdpEndpoint } from './external-chromium-agent-browser-environment'
import {
  AgentBrowserCreatedTab,
  parseAgentBrowserTabs
} from './external-chromium-agent-browser-protocol'
import type { ExternalChromiumBrowserSession } from './external-chromium-browser-session'
import {
  readExternalChromiumBrowserCdpUrl,
  runWithinDeadline,
  withExternalChromiumBrowserCdp
} from './external-chromium-page-cdp'

const INTERRUPTED_ATTACH_PROBE_MS = 1000
const CLOSE_TARGET_TIMEOUT_MS = 5_000
const HTTP_DISCOVERY_TIMEOUT_MS = 2_000
const TARGET_CLOSE_POLL_MS = 50
const closingByEndpoint = new Map<string, Promise<void>>()
const TargetList = lazyZodSchema(() =>
  z.object({ targetInfos: z.array(z.object({ type: z.string(), targetId: z.string() })) })
)

const BrowserVersion = lazyZodSchema(() => z.object({ webSocketDebuggerUrl: z.string() }))
const BrowserTargetList = lazyZodSchema(() =>
  z.array(z.object({ type: z.string().optional(), webSocketDebuggerUrl: z.string().optional() }))
)

export class AttachedChromiumTabs {
  private readonly ownedTargetIds = new Set<string>()
  private readonly unresolvedCreateLabels = new Set<string>()
  private awaitingFirstTarget = false
  // Keep the negotiated endpoint so shutdown does not depend on the driver daemon.
  private cdpUrl?: string

  constructor(
    private readonly driver: Pick<ExternalChromiumBrowserSession, 'run'>,
    private readonly cdpEndpoint: string
  ) {}

  async start(signal?: AbortSignal): Promise<string> {
    this.awaitingFirstTarget = true
    this.cdpUrl = undefined
    const target = await this.readPinnedTarget({ signal })
    if (!target) {
      throw new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, 'Chromium did not open an Orca tab.')
    }
    this.ownedTargetIds.add(target)
    this.awaitingFirstTarget = false
    this.cdpUrl = await readExternalChromiumBrowserCdpUrl(this.driver, { signal })
    return target
  }

  async create(url: string): Promise<string> {
    const label = `orca-${randomUUID()}`
    try {
      // The driver's tab creation applies session settings before the first navigation.
      const { targetId } = AgentBrowserCreatedTab.parse(
        await this.driver.run(['tab', 'new', '--label', label, url])
      )
      if (!targetId) {
        throw new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, 'Chromium did not open an Orca tab.')
      }
      this.ownedTargetIds.add(targetId)
      return targetId
    } catch (error) {
      // A failed navigation or setup step can leave a tab registered by the driver.
      const targetId = await this.driver
        .run(['tab'], { timeoutMs: INTERRUPTED_ATTACH_PROBE_MS })
        .then(
          (result) => parseAgentBrowserTabs(result).find((tab) => tab.label === label)?.targetId
        )
        .catch(() => undefined)
      if (targetId) {
        this.ownedTargetIds.add(targetId)
        await this.close(targetId).catch(() => undefined)
      } else {
        this.unresolvedCreateLabels.add(label)
      }
      throw error
    }
  }

  async close(targetId: string): Promise<void> {
    if (!this.ownedTargetIds.has(targetId)) {
      throw new BrowserError('browser_tab_not_found', 'The browser tab is no longer owned by Orca.')
    }
    await this.closeTargets([targetId], Date.now() + CLOSE_TARGET_TIMEOUT_MS)
  }

  async closeAll(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    if (this.awaitingFirstTarget) {
      // The command client can abort before receiving an answer from the pinned daemon. Its
      // fresh session never adopts an owner tab, so a brief probe can recover its initial target.
      const probeDeadline = Math.min(deadline, Date.now() + INTERRUPTED_ATTACH_PROBE_MS)
      const target = await runWithinDeadline(
        probeDeadline,
        'Chromium tab lookup',
        (timeoutMs, signal) => this.readPinnedTarget({ timeoutMs, signal })
      ).catch(() => undefined)
      if (target) {
        this.ownedTargetIds.add(target)
      }
      this.awaitingFirstTarget = false
    }
    if (this.unresolvedCreateLabels.size) {
      const probeTabs = () =>
        runWithinDeadline(
          Math.min(deadline, Date.now() + INTERRUPTED_ATTACH_PROBE_MS),
          'Chromium tab lookup',
          (timeoutMs, signal) =>
            this.driver.run(['tab'], { timeoutMs, signal }).then(parseAgentBrowserTabs)
        )
      const tabs = await probeTabs()
        .catch(() => probeTabs())
        .catch(() => [])
      for (const tab of tabs) {
        if (tab.targetId && tab.label && this.unresolvedCreateLabels.delete(tab.label)) {
          this.ownedTargetIds.add(tab.targetId)
        }
      }
    }
    if (this.ownedTargetIds.size) {
      await this.closeTargets([...this.ownedTargetIds], deadline)
    }
  }

  private async readPinnedTarget(options: {
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<string | undefined> {
    const tabs = parseAgentBrowserTabs(await this.driver.run(['tab'], options))
    return tabs.find((tab) => tab.active)?.targetId
  }

  private async closeTargets(targetIds: readonly string[], deadline: number): Promise<void> {
    await runWithinDeadline(deadline, 'Chromium tab cleanup', async (_timeoutMs, signal) => {
      // Startup can record a target before the driver returns its negotiated endpoint.
      const cdpUrl = (this.cdpUrl ??= await resolveConfiguredChromiumBrowserCdpUrl(
        this.cdpEndpoint,
        signal
      ))
      // Handshakes can overlap; only target mutations need to hold the per-browser queue.
      await withExternalChromiumBrowserCdp(
        cdpUrl,
        (send) =>
          runKeyedSerializedOperation(closingByEndpoint, cdpUrl, async () => {
            if (!signal?.aborted) {
              await this.closeTargetsOnConnection(send, targetIds, deadline)
            }
          }),
        deadline
      )
    })
  }

  private async closeTargetsOnConnection(
    send: CdpCommandSender,
    targetIds: readonly string[],
    deadline: number
  ): Promise<void> {
    // The driver can report a close without seeing the browser's target disappear.
    const pages = await readPageTargets(send)
    const pending = new Set<string>()
    for (const targetId of targetIds) {
      if (pages.has(targetId)) {
        pending.add(targetId)
      } else {
        this.ownedTargetIds.delete(targetId)
      }
    }
    if (pending.size && pending.size === pages.size) {
      await send('Target.createTarget', { url: 'about:blank' })
    }
    await Promise.allSettled(
      [...pending].map((targetId) => send('Target.closeTarget', { targetId }))
    )
    while (pending.size && Date.now() < deadline) {
      const remaining = await readPageTargets(send)
      for (const targetId of pending) {
        if (!remaining.has(targetId)) {
          pending.delete(targetId)
          this.ownedTargetIds.delete(targetId)
        }
      }
      const waitMs = Math.min(TARGET_CLOSE_POLL_MS, deadline - Date.now())
      if (pending.size && waitMs > 0) {
        await delay(waitMs)
      }
    }
    if (pending.size) {
      throw new BrowserError('browser_timeout', 'Chromium did not close an Orca tab.')
    }
  }
}

async function readPageTargets(send: CdpCommandSender): Promise<Set<string>> {
  const { targetInfos } = TargetList.parse(await send('Target.getTargets'))
  return new Set(
    targetInfos.filter((target) => target.type === 'page').map((target) => target.targetId)
  )
}

async function resolveConfiguredChromiumBrowserCdpUrl(
  cdpEndpoint: string,
  signal?: AbortSignal
): Promise<string> {
  const endpoint = parseChromiumCdpEndpoint(cdpEndpoint)
  if (!endpoint) {
    throw new BrowserError('browser_error', 'Could not discover the browser DevTools connection.')
  }
  if (endpoint.protocol === 'ws:' || endpoint.protocol === 'wss:') {
    return cdpEndpoint
  }
  const socketProtocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  // Match the driver's handling of provider URLs presented with an HTTP scheme.
  if (!endpoint.port && endpoint.pathname === '/') {
    endpoint.protocol = socketProtocol
    return endpoint.href
  }
  endpoint.port ||= '9222'
  const version = BrowserVersion.safeParse(
    await readChromiumDiscovery(endpoint, '/json/version', signal)
  ).data
  let socket = parseDiscoveredBrowserSocket(version?.webSocketDebuggerUrl)
  if (!socket) {
    const targets = BrowserTargetList.safeParse(
      await readChromiumDiscovery(endpoint, '/json/list', signal)
    ).data
    const browser = targets?.find((target) => target.type === 'browser') ?? targets?.[0]
    socket = parseDiscoveredBrowserSocket(browser?.webSocketDebuggerUrl)
  }
  signal?.throwIfAborted()
  // Keep the configured authority behind proxies. Chrome's UI-based debugging can expose
  // only /devtools/browser; cleanup verifies that connection with Target.getTargets.
  const query = new URLSearchParams(endpoint.search)
  endpoint.protocol = socketProtocol
  endpoint.pathname = socket?.pathname ?? '/devtools/browser'
  endpoint.search = socket?.search ?? ''
  for (const [key, value] of query) {
    endpoint.searchParams.append(key, value)
  }
  return endpoint.href
}

function parseDiscoveredBrowserSocket(value?: string): URL | null {
  const socket = value ? parseChromiumCdpEndpoint(value) : null
  return socket && (socket.protocol === 'ws:' || socket.protocol === 'wss:') ? socket : null
}

async function readChromiumDiscovery(
  endpoint: URL,
  path: '/json/version' | '/json/list',
  signal?: AbortSignal
): Promise<unknown> {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(HTTP_DISCOVERY_TIMEOUT_MS)
  try {
    const response = await fetch(new URL(path, endpoint), {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error'
    })
    if (!response.ok) {
      await response.body?.cancel()
      return undefined
    }
    return await response.json()
  } catch {
    // A failed or unsupported discovery route must not prevent trying the next one.
    signal?.throwIfAborted()
    return undefined
  }
}
