import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ClaudeHostRunningSessionsMove } from '../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeHostAskNotice } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { announceHostMove, dismissHostAskToast } from './claude-account-switch-toasts'
import { moveUnheldClaudeSessions } from './claude-account-switch-unheld-sessions'

// The Ask a host leaves open after a switch: one toast per host, replaced by each later switch.
const hostAskGenerationByOwner = new Map<string, number>()
/** The host's latest re-ask per owner, which a slower switch reply must not shrink. */
const reaskedHostMoveByOwner = new Map<string, ClaudeHostAskNotice>()
/** The Ask a re-ask's Restart answered, which a slower switch reply must not offer again. */
const answeredAskIdByOwner = new Map<string, string>()

export function hostOwnerKey(owner: RuntimeClientTarget): string {
  return owner.kind === 'local' ? 'local' : `environment:${owner.environmentId}`
}

export function hostAskToastId(ownerKey: string): string {
  return `claude-account-switch-host-ask:${ownerKey}`
}

export function nextHostAskGeneration(ownerKey: string): number {
  const next = (hostAskGenerationByOwner.get(ownerKey) ?? 0) + 1
  hostAskGenerationByOwner.set(ownerKey, next)
  reaskedHostMoveByOwner.delete(ownerKey)
  answeredAskIdByOwner.delete(ownerKey)
  dismissHostAskToast(hostAskToastId(ownerKey))
  return next
}

export function isCurrentHostAsk(ownerKey: string, generation: number | undefined): boolean {
  return hostAskGenerationByOwner.get(ownerKey) === generation
}

/** The host kept a terminal it meant to move unasked: offer its open Ask's Restart, as after the switch. */
export function reaskUnheldClaudeSessions(notice: ClaudeHostAskNotice): void {
  const { change, move } = notice
  const ownerKey = hostOwnerKey({ kind: 'local' })
  reaskedHostMoveByOwner.set(ownerKey, notice)
  const generation = hostAskGenerationByOwner.get(ownerKey)
  const restart = () => {
    // Answered: a slower switch reply must not bring this Ask back.
    if (reaskedHostMoveByOwner.get(ownerKey) === notice) {
      reaskedHostMoveByOwner.delete(ownerKey)
    }
    if (move.askId) {
      answeredAskIdByOwner.set(ownerKey, move.askId)
    }
    return isCurrentHostAsk(ownerKey, generation)
      ? moveUnheldClaudeSessions({
          ...change,
          runningSessions: 'restart',
          answersAskFor: change.after.accountId,
          ...(move.askId ? { answersAskId: move.askId } : {})
        })
      : Promise.resolve(undefined)
  }
  announceHostMove(move, change.before, change.after, restart, hostAskToastId(ownerKey))
}

/** The switch's reply counts its Ask as planned; a re-ask since then may have grown it. */
export function withReaskedHostMove(
  ownerKey: string,
  move: ClaudeHostRunningSessionsMove | undefined,
  after: { accountId: string | null }
): ClaudeHostRunningSessionsMove | undefined {
  if (move?.askId !== undefined && answeredAskIdByOwner.get(ownerKey) === move.askId) {
    const { canRestart = 0, askId: _answered, ...rest } = move
    return { ...rest, notMoved: rest.notMoved - canRestart }
  }
  const notice = reaskedHostMoveByOwner.get(ownerKey)
  const reasked = notice?.move
  const planned = move?.canRestart ?? 0
  // Only this switch's own Ask: an earlier switch's late re-ask names another askId or account.
  if (
    !notice ||
    !reasked?.canRestart ||
    reasked.canRestart <= planned ||
    notice.change.after.accountId !== after.accountId ||
    (move?.askId !== undefined && move.askId !== reasked.askId)
  ) {
    return move
  }
  return {
    restarting: move?.restarting ?? 0,
    ...move,
    notMoved: (move?.notMoved ?? 0) + reasked.canRestart - planned,
    canRestart: reasked.canRestart,
    ...(reasked.askId ? { askId: reasked.askId } : {})
  }
}
