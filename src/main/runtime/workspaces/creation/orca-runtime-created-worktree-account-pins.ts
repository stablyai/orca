import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import { pinCreatedWorktreeAccounts } from '../../../workspaces/creation/created-worktree-account-pins'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { OrcaRuntimeWithCreateManagedWorktree } from './workspace-creation'

/** Worker accounts (#9496): pins a new worktree to the accounts chosen at creation. */
export abstract class OrcaRuntimeWithCreatedWorktreeAccountPins extends OrcaRuntimeWithCreateManagedWorktree {
  override createManagedWorktree(
    args: RuntimeManagedWorktreeCreateArgs
  ): Promise<CreateWorktreeResult> {
    if (!args.accountPins) {
      return super.createManagedWorktree(args)
    }
    return super.createManagedWorktree({
      ...args,
      // Registered before the startup terminal spawns, so the agent starts on the chosen account.
      onWorkspaceCreated: (worktreeId) => {
        pinCreatedWorktreeAccounts(this.requireStore(), worktreeId, args.accountPins)
        args.onWorkspaceCreated?.(worktreeId)
      }
    })
  }
}
