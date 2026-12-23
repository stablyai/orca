import { useAppStore } from '@/store/index'
import type { ResumeSleepingAgentSessionsOptions } from '../../agent-session/resume/sleeping-agent-session-launch'
import type { WorktreeAgentActivationOutcome } from './worktree-agent-activation-gate'
import { resolveActivationPtyListScope } from './worktree-activation-pty-inventory'

type Activation = {
  gate: Promise<WorktreeAgentActivationOutcome>
  superseded: boolean
  wake?: ResumeSleepingAgentSessionsOptions
}

const inFlightByWorktreeId = new Map<string, Map<string | null, Activation>>()

export function queueWorktreeActivation(
  worktreeId: string,
  run: (
    isCurrent: () => boolean,
    getWake: () => ResumeSleepingAgentSessionsOptions | undefined
  ) => Promise<WorktreeAgentActivationOutcome>,
  wake?: ResumeSleepingAgentSessionsOptions
): Promise<WorktreeAgentActivationOutcome> {
  const inventoryConnection = () =>
    resolveActivationPtyListScope(useAppStore.getState(), worktreeId)?.connectionId
  const connectionId = inventoryConnection()
  const requests = inFlightByWorktreeId.get(worktreeId) ?? new Map<string | null, Activation>()
  // Keep a pending phone wake with its owner, never its stale inventory.
  const supersedeOtherHosts = () => {
    for (const [id, request] of requests) {
      if (id !== connectionId) {
        request.superseded = true
        if (!request.wake) {
          requests.delete(id)
        }
      }
    }
  }
  supersedeOtherHosts()
  if (connectionId === undefined) {
    if (requests.size === 0) {
      inFlightByWorktreeId.delete(worktreeId)
    }
    return Promise.resolve('blocked')
  }
  const existing = requests.get(connectionId)
  if (existing && !existing.superseded) {
    existing.wake ??= wake
    return existing.gate
  }

  const isCurrent = (): boolean =>
    !request.superseded &&
    requests.get(connectionId) === request &&
    inventoryConnection() === connectionId
  const attempt = (): Promise<WorktreeAgentActivationOutcome> =>
    isCurrent() ? run(isCurrent, () => request.wake) : Promise.resolve('blocked')
  const gate = Promise.resolve()
    .then(attempt)
    .then((outcome) => {
      // A returning desktop activation may already have taken over this one-shot wake.
      if (
        outcome === 'blocked' &&
        request.wake &&
        request.superseded &&
        requests.get(connectionId) === request &&
        inventoryConnection() === connectionId
      ) {
        supersedeOtherHosts()
        request.superseded = false
        return attempt()
      }
      return outcome
    })
    .catch((error: unknown) => {
      console.warn('[worktree-activation] recovery failed', error)
      return 'blocked' as const
    })
    .finally(() => {
      if (requests.get(connectionId) === request) {
        requests.delete(connectionId)
        if (!requests.size) {
          inFlightByWorktreeId.delete(worktreeId)
        }
      }
    })
  const request: Activation = { gate, superseded: false, wake: wake ?? existing?.wake }
  requests.set(connectionId, request)
  inFlightByWorktreeId.set(worktreeId, requests)
  return gate
}
