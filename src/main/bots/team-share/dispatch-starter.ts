// Whose work a Run's worker is, stamped once as it starts (`starter_person`) and read back by every
// placement of it. Decided from facts no window or terminal state can race: the caller's scope, a
// teammate terminal's id, a worker's own Run, a chat's stamp. Never worked out from what is around.
import type { Bot } from '../../../shared/bot-types'
import { botHomeKey } from '../../../shared/bots/chats/bot-home-of'
import type { PersonWorkspaceRef } from '../../../shared/workspace/identity/person-workspace-key'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'
import { chatPersonOf, runStarter } from './chat-tab-person'

/** The owner (`owner`), one teammate by account (`botHomeKey`: `account:<id>`), or a starter Orca
 *  cannot name (`no-one`): a worker chat with no Dispatch. A teammate of no agent here (their share
 *  gone) is no one in every Home. */
export type DispatchStarter = string

export type DispatchStarterSources = BotConversationActsForSources & {
  /** The teammate whose own terminal a handle names, from its K-minted PTY id alone. */
  teammateOfTerminalHandle(handle: string): PersonWorkspaceRef | null
}

/** Whose work a Run a caller starts is, decided as it starts. A teammate's call (their scope, or
 *  their own terminal) is theirs; a worker's terminal does its own Run's starter's work; a chat's is
 *  whose its stamp names (`chatPersonOf`). Every other call came through the owner's own runtime
 *  with nothing naming a teammate, so it is the owner's. */
export function dispatchStarterOf(
  sources: DispatchStarterSources,
  bots: readonly Bot[],
  creator: DispatchCreator,
  scope: RpcCallerScope | undefined
): DispatchStarter {
  if (scope?.kind === 'bot-share') {
    // A view of their workspace starts its viewer's own work: the owner's, or another teammate's.
    const viewer = scope.viewedBy ?? { accountId: scope.accountId }
    return viewer === 'owner' ? 'owner' : botHomeKey(viewer)
  }
  // With no agent shared with anyone, every starter here is the owner.
  if (creator.kind === 'system' || !bots.some((bot) => bot.shares?.some(isAccountShare))) {
    return 'owner'
  }
  if (creator.kind === 'terminal') {
    // A teammate's own terminal is theirs whatever agent runs in it, a chat-reporting one too.
    const teammate = sources.teammateOfTerminalHandle(creator.handle)
    if (teammate) {
      return botHomeKey({ accountId: teammate.accountId })
    }
    // A worker's terminal (anywhere, kept open after its Run) does its Run's starter's work.
    const run = sources
      .getOrchestrationDb()
      .dispatchLookup.getLatestDispatchForTerminal(creator.handle, creator.paneKey)
    if (run && !creator.orcaSessionId) {
      return runStarter(run)
    }
  }
  return creator.orcaSessionId
    ? chatPersonOf(sources, bots, creator.orcaSessionId).starter
    : 'owner'
}

const isAccountShare = (share: { kind: string }) => share.kind === 'account'
