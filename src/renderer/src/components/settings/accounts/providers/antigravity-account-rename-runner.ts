import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { renameAntigravityAccount } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { announceAntigravityAccountSwitchFailure } from '@/lib/provider-accounts/antigravity-account-switch-toasts'

export type CommittedAntigravityRename = {
  /** Reads issued at or before this sequence may predate the committed rename on disk. */
  afterRead: number
  displayName: string | null
}

function withAccountDisplayName(
  current: AntigravityAccountState,
  accountId: string,
  displayName: string | null
): AntigravityAccountState {
  if (!current.accounts.some((account) => account.id === accountId)) {
    return current
  }
  return {
    ...current,
    accounts: current.accounts.map((account) => {
      if (account.id !== accountId) {
        return account
      }
      const { displayName: _previous, ...rest } = account
      return displayName ? { ...rest, displayName } : rest
    })
  }
}

/** Preserves recently committed renames over reads that started before the rename settled, pruning once a newer read arrives. */
export function reconcileAntigravityStateRenames(
  next: AntigravityAccountState | null,
  read: number,
  committedRenames: Map<string, CommittedAntigravityRename>
): AntigravityAccountState | null {
  if (!next || committedRenames.size === 0) {
    return next
  }
  let reconciled = next
  for (const [accountId, entry] of committedRenames) {
    if (read > entry.afterRead) {
      committedRenames.delete(accountId)
    } else {
      reconciled = withAccountDisplayName(reconciled, accountId, entry.displayName)
    }
  }
  return reconciled
}

/** Renames one Antigravity account outside React component scope so React Compiler keeps memoization. */
export async function runAntigravityAccountRename(params: {
  owner: RuntimeClientTarget
  target: AntigravityAccountTarget
  hostLabel: string | null
  accountId: string
  displayName: string
  mounted: RefObject<boolean>
  reads: RefObject<{ issued: number; applied: number }>
  committedRenames: RefObject<Map<string, CommittedAntigravityRename>>
  setState: Dispatch<SetStateAction<AntigravityAccountState | null>>
  setRenamingAccountIds: Dispatch<SetStateAction<ReadonlySet<string>>>
}): Promise<void> {
  const {
    owner,
    target,
    hostLabel,
    accountId,
    displayName,
    mounted,
    reads,
    committedRenames,
    setState,
    setRenamingAccountIds
  } = params
  const setPending = (pending: boolean): void => {
    if (!mounted.current) {
      return
    }
    setRenamingAccountIds((previous) => {
      const next = new Set(previous)
      if (pending) {
        next.add(accountId)
      } else {
        next.delete(accountId)
      }
      return next
    })
  }
  setPending(true)
  try {
    const reply = await renameAntigravityAccount(owner, target, accountId, displayName, hostLabel)
    if (mounted.current) {
      committedRenames.current.set(reply.accountId, {
        afterRead: reads.current.issued,
        displayName: reply.displayName
      })
      setState((current) =>
        current ? withAccountDisplayName(current, reply.accountId, reply.displayName) : null
      )
    }
  } catch (cause) {
    announceAntigravityAccountSwitchFailure(cause)
  } finally {
    setPending(false)
  }
}
