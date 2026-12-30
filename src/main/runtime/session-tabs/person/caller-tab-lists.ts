import type { Bot } from '#shared/bots/core/bot-record-schemas'
import type { PersonWorkspaceRef } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import {
  teammateTabListKey,
  isTeammateTabList,
  tabOwnerOf,
  type TeammateTabListKey,
  type TabTeammate
} from '../../../bots/team-share/teammate-rules'
import { holderOfTabList, resolveTabListTarget } from './person-workspace-target'

export type CallerTabListsHost = {
  getBots(): readonly Bot[]
  explicitWorktreeId(selector: string): string | null
  resolveWorkspace(selector: string): Promise<{ id: string }>
  teammateOfTerminal(handle: string): PersonWorkspaceRef | null
}

/** The tab list an RPC caller's write lands in: a teammate's own workspace in their agent's Home. */
export class CallerTabLists {
  constructor(private readonly host: CallerTabListsHost) {}

  /** The stamp a caller's terminal in `worktreeSelector` takes: theirs in their agent's Home. */
  async holderOf(
    worktreeSelector: string | undefined,
    scope: RpcCallerScope | undefined
  ): Promise<TeammateTabListKey | undefined> {
    if (worktreeSelector === undefined || scope?.kind !== 'bot-share') {
      return undefined
    }
    const selector = await this.selectorOf(worktreeSelector, scope)
    return selector === worktreeSelector
      ? undefined
      : holderOfTabList(selector.slice('id:'.length)).holder
  }

  /** The selector a caller's tab write on `worktreeSelector` lands in: their own workspace in their
   *  agent's Home (`resolveTabListTarget`), else the one it names. Physical work (files, git, the
   *  terminal's folder) keeps the selector the caller sent. */
  async selectorOf(worktreeSelector: string, scope: RpcCallerScope | undefined): Promise<string> {
    if (scope?.kind !== 'bot-share') {
      return worktreeSelector
    }
    const worktreeId =
      this.host.explicitWorktreeId(worktreeSelector) ??
      (await this.host.resolveWorkspace(worktreeSelector)).id
    const { list } = resolveTabListTarget(this.host.getBots(), worktreeId, scope)
    return list === worktreeId ? worktreeSelector : `id:${list}`
  }

  /** The teammate's own list a browser call lands in (`selectorOf`): in the workspace it
   *  names, else their agent's Home. Undefined when there is none (another workspace, no agent), which
   *  `TEAMMATE_BROWSER_METHODS` answers as an empty list, never the host's. */
  async browserListOf(
    params: { worktree?: string },
    scope: RpcCallerScope | undefined
  ): Promise<string | undefined> {
    if (scope?.kind !== 'bot-share') {
      return undefined
    }
    const agent = this.host.getBots().find((bot) => bot.id === scope.botId)
    const worktree =
      params.worktree ?? (agent ? `id:${folderWorkspaceKey(agent.folderWorkspaceId)}` : undefined)
    if (worktree === undefined) {
      return undefined
    }
    const selector = await this.selectorOf(worktree, scope)
    return selector === worktree ? undefined : selector.slice('id:'.length)
  }

  /** The teammate whose own workspace a terminal's PTY is filed under, by its handle
   *  (`teammateOfTerminalHandle`): no window graph is read, so a reload never hides one. */
  terminalHolderOf(handle: string): TeammateTabListKey | undefined {
    const teammate = this.host.teammateOfTerminal(handle)
    return teammate ? teammateTabListKey(teammate) : undefined
  }

  /** Whether a workspace a teammate's call names is their own Home; an unknown one is not. */
  async namesOwnHome(worktreeSelector: string, teammate: TabTeammate): Promise<boolean> {
    const worktreeId =
      this.host.explicitWorktreeId(worktreeSelector) ??
      (await this.host.resolveWorkspace(worktreeSelector).then(
        (worktree) => worktree.id,
        () => null
      ))
    return (
      worktreeId !== null &&
      isTeammateTabList(tabOwnerOf(worktreeId, teammate, this.host.getBots()))
    )
  }
}
