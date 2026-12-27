// Desktop-side local loopback OAuth callback relay for remote-host MCP sign-ins.
import type {
  OauthLoopbackHost,
  OauthLoopbackOutcome,
  OauthLoopbackWaitResult
} from '../../../../shared/oauth-loopback-ipc'

const DEFAULT_CALLBACK_PATH = '/callback'
const DEFAULT_TIMEOUT_MS = 10 * 60_000

export type ParsedLoopbackEndpoint = { host: OauthLoopbackHost; port: number; path: string }
export type ParsedLoopbackRedirect = ParsedLoopbackEndpoint & { state: string | null }
type LoopbackCallbackFn = (
  received: Extract<OauthLoopbackWaitResult, { status: 'received' }>
) => Promise<OauthLoopbackOutcome>

function loopbackHostOf(hostname: string): OauthLoopbackHost | null {
  return hostname === '127.0.0.1' || hostname === 'localhost'
    ? hostname
    : hostname === '[::1]' || hostname === '::1'
      ? '::1'
      : null
}

export function parseLoopbackEndpoint(rawUrl: string): ParsedLoopbackEndpoint | null {
  try {
    const url = new URL(rawUrl)
    const host = loopbackHostOf(url.hostname)
    const port = Number(url.port)
    return url.protocol === 'http:' &&
      !url.username &&
      !url.password &&
      host &&
      Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65_535 &&
      url.pathname.startsWith('/')
      ? { host, port, path: url.pathname }
      : null
  } catch {
    return null
  }
}

export function parseLoopbackRedirect(authorizationUrl: string): ParsedLoopbackRedirect | null {
  try {
    const auth = new URL(authorizationUrl)
    const redirects = auth.searchParams.getAll('redirect_uri')
    const states = auth.searchParams.getAll('state')
    const endpoint = redirects.length === 1 ? parseLoopbackEndpoint(redirects[0]!) : null
    if (!endpoint || states.length > 1) {
      return null
    }
    return { ...endpoint, state: states[0]?.trim() ? states[0]! : null }
  } catch {
    return null
  }
}

export type OwnedRemoteLoopbackHandle = {
  readonly port: number
  /** Arms the bound listener for `attempt` (or re-binds for older hosts that ignored `callerLoopbackPort`). */
  armForAttempt: (
    attempt: { authorizationUrl: string; redirectUri: string; expiresAt: number },
    onCallback: LoopbackCallbackFn,
    onEnded?: () => void
  ) => Promise<boolean>
  cancel: () => void
}

function watchLoopbackListener(
  api: NonNullable<Window['api']['oauthLoopback']>,
  listenerId: string,
  onCallback: LoopbackCallbackFn,
  onReceived: () => void,
  onClear: () => void,
  onEnded?: () => void
): void {
  void api
    .wait({ listenerId })
    .then(async (result) => {
      if (result.status !== 'received') {
        onClear()
        onEnded?.()
        return
      }
      onReceived()
      let outcome: OauthLoopbackOutcome
      try {
        outcome = await onCallback(result)
      } catch {
        outcome = { ok: false }
      }
      onClear()
      await api.finish({ listenerId, outcome }).catch(() => {})
    })
    .catch(() => {
      onClear()
      onEnded?.()
    })
}

export function createManagedLoopback(
  api: NonNullable<Window['api']['oauthLoopback']>,
  initialId: string
) {
  let activeId: string | null = initialId
  let cancelled = false
  let received = false
  return {
    isCancelled: () => cancelled,
    id: () => activeId,
    replace: (nextId: string | null) => {
      activeId = nextId
    },
    watch: (listenerId: string, onCallback: LoopbackCallbackFn, onEnded?: () => void) =>
      watchLoopbackListener(
        api,
        listenerId,
        onCallback,
        () => {
          received = true
        },
        () => {
          if (activeId === listenerId) {
            activeId = null
          }
        },
        () => {
          if (!cancelled) {
            onEnded?.()
          }
        }
      ),
    cancel: (): void => {
      cancelled = true
      if (!received && activeId !== null) {
        const id = activeId
        activeId = null
        void api.cancel({ listenerId: id }).catch(() => {})
      }
    }
  }
}

/** Opens an ephemeral 127.0.0.1 listener for `mcpServers.signIn.start` / `bots.tools.signIn.start` / `google.signIn.start`. */
export async function openOwnedRemoteLoopback(
  timeoutMs = DEFAULT_TIMEOUT_MS,
  path = DEFAULT_CALLBACK_PATH
): Promise<OwnedRemoteLoopbackHandle | null> {
  const api = window.api?.oauthLoopback
  if (!api) {
    return null
  }
  const opened = await api
    .open({
      host: '127.0.0.1',
      port: 0,
      path,
      requireState: true,
      timeoutMs
    })
    .catch(() => null)
  if (!opened) {
    return null
  }

  const managed = createManagedLoopback(api, opened.listenerId)

  const armForAttempt: OwnedRemoteLoopbackHandle['armForAttempt'] = async (
    attempt,
    onCallback,
    onEnded
  ) => {
    const currentId = managed.id()
    if (managed.isCancelled() || currentId === null) {
      return false
    }
    const endpoint = parseLoopbackEndpoint(attempt.redirectUri)
    let state: string | null = null
    try {
      const states = new URL(attempt.authorizationUrl).searchParams.getAll('state')
      state = states.length === 1 && states[0] ? states[0] : null
    } catch {
      state = null
    }
    if (!endpoint || !state) {
      managed.cancel()
      return false
    }
    const sameListener =
      endpoint.host === '127.0.0.1' && endpoint.port === opened.port && endpoint.path === path
    let listenerId = currentId
    if (sameListener) {
      const armed = await api
        .arm({ listenerId: currentId, expectedState: state })
        .catch(() => false)
      if (!armed || managed.isCancelled()) {
        managed.cancel()
        return false
      }
    } else {
      // Older remote hosts ignore `callerLoopbackPort`; bind their ephemeral port with local timeoutMs.
      managed.replace(null)
      void api.cancel({ listenerId: currentId }).catch(() => {})
      const rebound = await api
        .open({ ...endpoint, expectedState: state, requireState: true, timeoutMs })
        .catch(() => null)
      if (!rebound || managed.isCancelled()) {
        if (rebound) {
          void api.cancel({ listenerId: rebound.listenerId }).catch(() => {})
        }
        return false
      }
      managed.replace(rebound.listenerId)
      listenerId = rebound.listenerId
    }
    managed.watch(listenerId, onCallback, onEnded)
    return true
  }

  return { port: opened.port, armForAttempt, cancel: managed.cancel }
}

export type KeyedOwnedLoopbacks = {
  open: (key: string, timeoutMs?: number) => Promise<OwnedRemoteLoopbackHandle | null>
  has: (key: string) => boolean
  set: (key: string, handle: AgentMcpRemoteLoopbackHandle) => void
  cancel: (key: string) => void
  /** Cancels `handle` and removes the keyed entry only if it is still `handle`. */
  cancelHandle: (key: string, handle: AgentMcpRemoteLoopbackHandle | null) => void
  clear: () => void
}

/** Runs an RPC finish callback for a caught loopback query, returning the browser-tab outcome. */
export async function settleRemoteOwnedLoopback<T extends { state: string }>(
  onFinishing: () => void,
  finishRpc: () => Promise<T>,
  onSettled: (view: T) => void,
  onError: () => void
): Promise<OauthLoopbackOutcome> {
  onFinishing()
  try {
    const finished = await finishRpc()
    onSettled(finished)
    return { ok: finished.state !== 'failed' }
  } catch {
    onError()
    return { ok: false }
  }
}

/** Tracks one local loopback catcher per key, cancelling any replaced or settled entry. */
export function createKeyedOwnedLoopbacks(): KeyedOwnedLoopbacks {
  const active = new Map<string, AgentMcpRemoteLoopbackHandle>()
  const cancel = (key: string): void => {
    active.get(key)?.cancel()
    active.delete(key)
  }
  return {
    open: (key, timeoutMs) => {
      cancel(key)
      return openOwnedRemoteLoopback(timeoutMs)
    },
    has: (key) => active.has(key),
    set: (key, handle) => {
      cancel(key)
      active.set(key, handle)
    },
    cancel,
    cancelHandle: (key, handle) => {
      if (!handle) {
        return
      }
      handle.cancel()
      if (active.get(key) === handle) {
        active.delete(key)
      }
    },
    clear: () => {
      for (const handle of active.values()) {
        handle.cancel()
      }
      active.clear()
    }
  }
}

export type AgentMcpRemoteLoopbackHandle = { cancel: () => void }

/** Binds the loopback `redirect_uri` from a remote agent's OAuth URL (Claude/Codex `/mcp`). */
export async function openAgentMcpRemoteLoopback(
  authorizationUrl: string,
  timeoutMs: number,
  onCallback: (callbackUrl: string) => Promise<OauthLoopbackOutcome>,
  onEnded?: () => void
): Promise<AgentMcpRemoteLoopbackHandle | null> {
  const api = window.api?.oauthLoopback
  const parsed = api ? parseLoopbackRedirect(authorizationUrl) : null
  if (!api || !parsed) {
    return null
  }
  const opened = await api
    .open({
      host: parsed.host,
      port: parsed.port,
      path: parsed.path,
      ...(parsed.state ? { expectedState: parsed.state, requireState: true } : {}),
      timeoutMs
    })
    .catch(() => null)
  if (!opened) {
    return null
  }
  const managed = createManagedLoopback(api, opened.listenerId)
  managed.watch(opened.listenerId, (result) => onCallback(result.callbackUrl), onEnded)
  return { cancel: managed.cancel }
}
