import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export type CommittedRename = { afterSequence: number; displayName: string | null }

export const withDisplayName = (
  current: AntigravityAccountState,
  accountId: string,
  displayName: string | null
): AntigravityAccountState =>
  current.accounts.some((a) => a.id === accountId)
    ? {
        ...current,
        accounts: current.accounts.map((a) =>
          a.id !== accountId
            ? a
            : displayName
              ? { ...a, displayName }
              : (({ displayName: _prev, ...rest }) => rest)(a)
        )
      }
    : current

export function reconcileRenames(
  state: AntigravityAccountState,
  startedAt: number | undefined,
  committedRenames: Map<string, CommittedRename>
): AntigravityAccountState {
  if (committedRenames.size === 0 || startedAt === undefined) {
    return state
  }
  return [...committedRenames].reduce(
    (acc, [id, rename]) =>
      startedAt <= rename.afterSequence ? withDisplayName(acc, id, rename.displayName) : acc,
    state
  )
}
