// Signs a host's own gh in from this client (`github.hostAuth.*`): the host runs
// `gh auth login --web`, this window shows its one-time code, and the person approves on GitHub.
import { useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  GitHubHostAuthFailureCode,
  GitHubHostAuthPrompt,
  GitHubHostAuthStatus
} from '../../../../../shared/github/accounts/github-host-auth'

export type GitHubHostSignInView =
  | { phase: 'starting' }
  | { phase: 'waiting'; prompt: GitHubHostAuthPrompt }
  /** `gitSetupFailed`: gh signed in, but git on the host is not set up to use it. */
  | { phase: 'signedIn'; login: string | null; gitSetupFailed?: boolean }
  | { phase: 'cancelled' }
  | { phase: 'updateRequired' }
  /** `busy`: another client's sign-in holds the host; starting again with replace ends it. */
  | { phase: 'failed'; error: string; errorCode?: GitHubHostAuthFailureCode; busy?: boolean }

type DialogState = {
  target: RuntimeClientTarget
  view: GitHubHostSignInView
  onSignedIn?: () => void
} | null

// The wait answers when the flow changes; past this a paired call ends and the wait asks again.
const WAIT_TIMEOUT_MS = 60_000
const RETRY_MS = 2_000
const BUSY_PREFIX = 'Another GitHub sign-in is already running on this host'

let state: DialogState = null
let flowId: string | null = null
// Each open, restart, cancel and close starts a new attempt, so replies to older ones are dropped.
let attempt = 0
// Start and cancel requests reach the host in order, so a stale flow's cancel never ends a newer one.
let hostRequests: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function emit(next: DialogState): void {
  state = next
  listeners.forEach((listener) => listener())
}

function setView(view: GitHubHostSignInView): void {
  if (state) {
    emit({ ...state, view })
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useGitHubHostSignInDialog(): DialogState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state
  )
}

/** Opens the dialog for `target` and starts its host's sign-in; `onSignedIn` refreshes what failed. */
export function openGitHubHostSignIn(
  target: RuntimeClientTarget,
  options: { onSignedIn?: () => void } = {}
): void {
  cancelGitHubHostSignIn()
  emit({ target, view: { phase: 'starting' }, onSignedIn: options.onSignedIn })
  void start(false)
}

/** Starts again; `replace` ends a sign-in another client left running on that host. */
export function restartGitHubHostSignIn(replace = false): void {
  if (!state) {
    return
  }
  setView({ phase: 'starting' })
  void start(replace)
}

export function cancelGitHubHostSignIn(): void {
  attempt += 1
  const target = state?.target
  const running = flowId
  flowId = null
  setView({ phase: 'cancelled' })
  if (target && running) {
    cancelHostFlow(target, running)
  }
}

export function closeGitHubHostSignIn(): void {
  cancelGitHubHostSignIn()
  emit(null)
}

function cancelHostFlow(target: RuntimeClientTarget, id: string): void {
  hostRequests = hostRequests.then(() => sendHostCancel(target, id))
}

function sendHostCancel(target: RuntimeClientTarget, id: string): Promise<void> {
  return callRuntimeRpc(target, 'github.hostAuth.cancel', { flowId: id }).then(
    () => undefined,
    () => undefined
  )
}

async function start(replace: boolean): Promise<void> {
  const mine = ++attempt
  const target = state?.target
  if (!target) {
    return
  }
  let flow: GitHubHostAuthStatus | null = null
  let failure: unknown = null
  const request = hostRequests.then(async () => {
    if (mine !== attempt) {
      return
    }
    try {
      flow = await callRuntimeRpc<GitHubHostAuthStatus>(
        target,
        'github.hostAuth.start',
        replace ? { replace } : {}
      )
    } catch (error) {
      failure = error
      return
    }
    if (mine !== attempt) {
      // Cancelled or replaced while the host was starting: end that flow before any later request.
      await sendHostCancel(target, flow.flowId)
    }
  })
  hostRequests = request
  await request
  const started = flow as GitHubHostAuthStatus | null
  if (mine !== attempt) {
    return
  }
  if (!started) {
    if (failure instanceof RuntimeRpcCallError && failure.code === 'method_not_found') {
      setView({ phase: 'updateRequired' })
      return
    }
    const message = failure instanceof Error ? failure.message : String(failure)
    setView({ phase: 'failed', error: message, busy: message.startsWith(BUSY_PREFIX) })
    return
  }
  flowId = started.flowId
  await follow(mine, target, started)
}

async function follow(
  mine: number,
  target: RuntimeClientTarget,
  from: GitHubHostAuthStatus
): Promise<void> {
  let flow = from
  while (mine === attempt && flowId === flow.flowId) {
    if (flow.phase === 'signedIn') {
      flowId = null
      setView({
        phase: 'signedIn',
        login: flow.login ?? null,
        ...(flow.gitSetupFailed ? { gitSetupFailed: true } : {})
      })
      state?.onSignedIn?.()
      return
    }
    if (flow.phase === 'failed' || flow.phase === 'cancelled') {
      flowId = null
      setView(
        flow.phase === 'cancelled'
          ? { phase: 'cancelled' }
          : {
              phase: 'failed',
              error: flow.error ?? 'GitHub sign-in failed.',
              errorCode: flow.errorCode
            }
      )
      return
    }
    if (flow.phase === 'waiting' && flow.prompt) {
      setView({ phase: 'waiting', prompt: flow.prompt })
    }
    let next: GitHubHostAuthStatus | null = null
    try {
      next = await callRuntimeRpc<GitHubHostAuthStatus>(
        target,
        'github.hostAuth.wait',
        { flowId: flow.flowId, afterRevision: flow.revision },
        { timeoutMs: WAIT_TIMEOUT_MS }
      )
    } catch (error) {
      // The host answered and refused (it restarted, or the flow is gone); a lost reply asks again.
      if (error instanceof RuntimeRpcCallError && mine === attempt && flowId === flow.flowId) {
        flowId = null
        setView({ phase: 'failed', error: error.message })
        return
      }
    }
    if (next) {
      flow = next
    } else {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}
