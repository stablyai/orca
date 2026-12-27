import { actingShareScopeOf } from '../../../bots/team-share/teammate-view-caller'
import { InvalidArgumentError, type RpcContext } from '../core'

/** The host's Claude accounts are its owner's to assign; a teammate's chats run on that choice. */
export function assertClaudeAccountChoiceCaller(
  context: Pick<RpcContext, 'callerScope'>,
  choice: unknown
): void {
  if (choice !== undefined && actingShareScopeOf(context.callerScope)) {
    throw new InvalidArgumentError('Only the owner of this computer can choose its Claude account.')
  }
}
