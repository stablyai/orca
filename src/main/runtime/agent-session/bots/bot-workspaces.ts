import { botIdsForAgentListPanes } from '../../../bots/core/bot-change-notices'
import type { WiredBot } from '../../../bots/chats/bot-structured-session-wiring'
import type { BotController } from '../../../bots/core/bot-controller'
import type { BotChatTreeIndex } from '../../../bots/chat-tree/bot-chat-tree-index'
import { loadedBotGroupHomeFolderIds } from '../../../bots/groups/bot-group-runtime-registry'
import { botLinkedSkillsFolder } from '../../../bots/skills/bot-skill-projects'
import { worktreesUnderHomes } from '../../../bots/work/bot-handed-workspaces'
import { mergeBotEffectiveSkillRepoIds } from '../../../bots/workspaces/bot-project-runtime-env'
import { readHostBotWorkspacePlace } from '../../../bots/workspaces/bot-workspace-place'
import { createBotLookupIndex } from '#shared/bots/core/bot-lookup-index'
import type { BotWorkspacePlace } from '#shared/bots/work/bot-spawned-agent-mute'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'

/** Which bot a workspace, a chat or a pane belongs to. */
export class BotWorkspaces {
  /** The bots by their home workspace. */
  readonly homes = createBotLookupIndex(() => this.wiredBots())
  readonly groupHomeIds = () => loadedBotGroupHomeFolderIds(this.deps.host.key)

  constructor(
    private readonly deps: RuntimeBotsDeps,
    private readonly bots: BotController,
    private readonly chatTree: () => BotChatTreeIndex | null
  ) {}

  wiredBots(): readonly WiredBot[] {
    return this.deps.host.store?.getBots?.() ?? []
  }

  placeOf(workspaceId: string, executionHostId: ExecutionHostId): BotWorkspacePlace {
    return readHostBotWorkspacePlace(
      this.deps.host.store,
      workspaceId,
      executionHostId,
      this.groupHomeIds
    )
  }

  linkedSkillsFolder(workspaceId: string | null | undefined): string | null {
    const bot = this.homes.byHome(workspaceId)
    if (!bot) {
      return null
    }
    const { store } = this.deps.host
    const projectIds = store ? mergeBotEffectiveSkillRepoIds(bot, store) : (bot.skillProjects ?? [])
    // Unlinking every project hides its skills at once, before the folder's links are removed.
    return projectIds.length > 0 ? botLinkedSkillsFolder(bot.id) : null
  }

  /** The bot whose home the worktree is, or whose home it sits under. */
  botOf(worktreeId: string): string | null {
    const botByHome = this.botIdsByHome()
    const own = botByHome.get(worktreeId)
    if (own) {
      return own
    }
    const lineage = this.deps.host.store?.getAllWorkspaceLineage?.() ?? {}
    for (const [home, worktreeIds] of worktreesUnderHomes(lineage, [...botByHome.keys()])) {
      if (worktreeIds.has(worktreeId)) {
        return botByHome.get(home) ?? null
      }
    }
    return null
  }

  /** The bots whose chats' unread marks may have changed with these panes; undefined for any of them. */
  botsShownIn(paneKeys: ReadonlySet<string> | null): string[] | undefined {
    const bots = this.bots.list()
    if (bots.length === 0) {
      return []
    }
    if (paneKeys === null) {
      return undefined
    }
    let botByHome: Map<string, string> | null = null
    let records: ReturnType<typeof readAgentSessionRecordStore> | undefined
    const readRecords = () =>
      records === undefined ? (records = readAgentSessionRecordStore()) : records
    return botIdsForAgentListPanes(paneKeys, {
      hasBots: () => true,
      botOfHomeWorkspace: (worktreeId) => {
        botByHome ??= this.botIdsByHome(bots)
        return botByHome.get(worktreeId) ?? null
      },
      workspaceOfSession: (sessionId) =>
        readRecords()?.getRecord(sessionId)?.location.workspaceId ?? null,
      hasSessionRecords: () => readRecords() !== null,
      workspaceOfPane: (paneKey) => this.workspaceOfPane(paneKey),
      botOfSession: (sessionId) => this.chatTree()?.botOfSession(sessionId) ?? null
    })
  }

  private botIdsByHome(bots = this.bots.list()): Map<string, string> {
    return new Map(bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id]))
  }

  private workspaceOfPane(paneKey: string): string | null {
    const { agents, host, records } = this.deps
    const reportedIn =
      agents.agentTransitions.latestRow(paneKey)?.worktreeId ??
      host.inputs.getAgentStatusSnapshotForPane?.(paneKey)?.[0]?.worktreeId
    if (reportedIn) {
      return reportedIn
    }
    const tabId = parsePaneKey(paneKey)?.tabId
    return tabId ? (records.windowTabs.get(tabId)?.worktreeId ?? null) : null
  }
}
