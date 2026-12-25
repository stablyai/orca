import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readRestartHostLaunchTaken,
  type HostOfferRead,
  type NativeChatRestartOffer
} from './native-chat-restart-host-offer'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import type { ResumeRun } from '../runs/native-chat-resume-run'

export const RESTART_READ_RETRY_DELAYS_MS = [100, 250, 500] as const

export async function readDesktopCreatedChatIds(
  target: RuntimeClientTarget,
  offer: HostOfferRead,
  previous: Set<string> | null,
  refresh: boolean
): Promise<Set<string> | null> {
  if (target.kind === 'local' || offer.candidates.length + offer.failed.length === 0) {
    return null
  }
  if (previous !== null && !refresh) {
    return previous
  }
  try {
    return new Set((await window.api.runtimeEnvironments.desktopCreatedChatIds?.()) ?? [])
  } catch {
    return new Set()
  }
}

export function remoteRestartRuntimeId(status: RuntimeEnvironmentStatus | undefined) {
  const snapshot = status?.snapshot
  const verified = snapshot
    ? snapshot.verification === 'verified' && snapshot.transport === 'ready'
    : !!status?.status
  return verified ? status?.status?.runtimeId : undefined
}

/** A server's own launch resume brought every agent back and left none to offer: nothing to report. */
export function remoteLaunchClean(
  target: RuntimeClientTarget,
  run: ResumeRun,
  offer: NativeChatRestartOffer
): boolean {
  return (
    target.kind !== 'local' &&
    run.startedBy === 'launch' &&
    !run.inFlight &&
    offer.candidates.length + offer.failed.length === 0 &&
    (run.continued ?? []).every((entry) => entry.outcome === 'continued')
  )
}

/** Contact attempts belong to one occurrence; only a confirmed observation spends its first offer. */
export function createRemoteRestartOfferLifecycle({
  target,
  followHostLaunch,
  read,
  requestDialog,
  currentAction
}: {
  target: RuntimeClientTarget
  /** Resolves whether the server answered with its run; an older server's refusal leaves it to the read. */
  followHostLaunch: (ids: readonly string[], taken: readonly ResumeCandidate[]) => Promise<boolean>
  read: (current: () => boolean) => Promise<HostOfferRead>
  requestDialog: () => void
  currentAction: () => number
}) {
  let readyKey: string | undefined
  let observed = false
  /** A reconnect during the server's resume joins the one follow instead of starting another. */
  let following: Promise<boolean> | undefined
  let attempt: object | undefined
  let cancelWait: (() => void) | undefined
  function cancel() {
    attempt = undefined
    cancelWait?.()
    cancelWait = undefined
  }
  function follow(): Promise<boolean> {
    const key = readyKey
    const asked: Promise<boolean> = readRestartHostLaunchTaken(target).then(async (taken) => {
      const followed =
        taken !== 'unsupported' &&
        taken.length > 0 &&
        (await followHostLaunch(
          taken.map((row) => row.sessionId),
          taken
        ))
      // A lost contact can cut the server's answer short, so it is not this start's answer.
      if (!followed && readyKey !== key && following === asked) {
        following = undefined
      }
      return followed
    })
    return asked
  }
  async function discover() {
    const token = (attempt = {})
    let issued = currentAction()
    const current = () => attempt === token && currentAction() === issued
    // The server resumes its own agents first; wait for that, so only what it left is offered.
    if (!observed) {
      for (;;) {
        const pending = (following ??= follow())
        const followed = await pending
        if (attempt !== token) {
          return
        }
        // The follow already published the server's answer and asked for the toast if one is due.
        if (followed) {
          observed = true
          return
        }
        // Kept unless contact was lost during it; then ask the server again now it is back.
        if (following === pending) {
          break
        }
      }
      issued = currentAction()
    }
    for (const delay of [0, ...RESTART_READ_RETRY_DELAYS_MS]) {
      if (delay) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay)
          cancelWait = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
      if (!current()) {
        return
      }
      const answer = await read(current)
      if (!current()) {
        return
      }
      if (answer.available) {
        if (!observed && answer.candidates.length > 0) {
          requestDialog()
        }
        observed = true
        return
      }
    }
  }
  return {
    dispose: cancel,
    observeRuntimeStatus: (status: RuntimeEnvironmentStatus | undefined) => {
      const id = remoteRestartRuntimeId(status)
      const nextKey = id ? `${id}:${status?.hostContactEpoch ?? 0}` : undefined
      if (nextKey === readyKey) {
        return
      }
      readyKey = nextKey
      cancel()
      if (id) {
        void discover()
      }
    }
  }
}
