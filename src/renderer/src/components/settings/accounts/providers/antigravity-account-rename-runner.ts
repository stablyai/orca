import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { AntigravityAccountTarget } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { renameAntigravityAccount } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { applyAgyAccountRename } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { announceAntigravityAccountSwitchFailure } from '@/lib/provider-accounts/antigravity-account-switch-toasts'

/** Renames one Antigravity account outside React component scope so React Compiler keeps memoization. */
export async function runAntigravityAccountRename(params: {
  owner: RuntimeClientTarget
  target: AntigravityAccountTarget
  hostLabel: string | null
  accountId: string
  displayName: string
  mounted: RefObject<boolean>
  setRenamingAccountIds: Dispatch<SetStateAction<ReadonlySet<string>>>
}): Promise<void> {
  const { owner, target, hostLabel, accountId, displayName, mounted, setRenamingAccountIds } =
    params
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
    applyAgyAccountRename(owner, target, reply.accountId, reply.displayName)
  } catch (cause) {
    announceAntigravityAccountSwitchFailure(cause)
  } finally {
    setPending(false)
  }
}
