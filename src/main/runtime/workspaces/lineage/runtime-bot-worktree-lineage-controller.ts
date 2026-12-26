import { structuredWorkerProcessIncarnation } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { readActingSessionWorkspaceKey } from '../../rpc/orchestration/callers/orchestration-session-caller'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  chatPaneKey,
  chatPaneKeySessionId
} from '../../../../shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { workspaceKeyOfRow } from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { readHostBotWorkspacePlace } from '../../../bots/workspaces/bot-workspace-place'
import {
  loadedBotGroupHomeFolderIds,
  groupHomeMemberBot
} from '../../../bots/groups/bot-group-runtime-registry'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  botCreatedLineage,
  resolveBotCaller,
  resolveBotOwnerForActorWorkspace
} from './runtime-bot-created-lineage'
import { RuntimeWorktreeLineageController } from './runtime-worktree-lineage-controller'
import {
  enforceCreateLineageHostBoundary,
  type WorktreeLineageInput,
  type WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'

type LineageDeps = ConstructorParameters<typeof RuntimeWorktreeLineageController>[0]
type BotLineageDeps = LineageDeps & {
  /** The workspace key an acting agent session on this host runs in; rejects any other claim. */
  getSessionWorkspaceKey(sessionId: string): Promise<string>
  groupHomeMemberBot?: (
    workspaceKey: string,
    sessionId?: string
  ) => { botId: string; folderWorkspaceId: string } | undefined
  resolveOriginChatSessionId?: (sessionId: string) => string | undefined
}

function chatClearChainSessionIds(rootId: string, extraSessionId?: string): string[] {
  const store = readAgentSessionRecordStore()
  const ids = new Set<string>([rootId])
  if (extraSessionId) {
    ids.add(extraSessionId)
  }
  if (!store) {
    return [...ids]
  }
  let cursor: string | null = rootId
  while (cursor) {
    const record = store.getRecord(cursor)
    const next = record ? clearedInto(record) : null
    if (!next || ids.has(next)) {
      break
    }
    ids.add(next)
    cursor = next
  }
  return [...ids]
}

/** Resolves a bot-home session to its initiating visible chat root, walking past hidden dispatched worker chats. */
function resolveVisibleOriginChatSessionId(
  sessionId: string,
  getDb: LineageDeps['getDb']
): string | undefined {
  const rootOf = createChatOrcaSessionIdResolver()
  let current = rootOf(sessionId)
  const db = getDb()
  if (!db) {
    return current
  }
  const isChatDeleted = (id: string): boolean =>
    getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(id) ?? false
  const isStarter = (sessions: readonly string[], panes: readonly string[]): boolean => {
    const rows = db.db
      .prepare(
        `SELECT assignee_orca_session_id FROM dispatch_contexts
         WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
            OR creator_pane_key IN (SELECT value FROM json_each(?2))
         UNION ALL
         SELECT NULL AS assignee_orca_session_id FROM remote_dispatches
         WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
            OR creator_pane_key IN (SELECT value FROM json_each(?2))`
      )
      .all(JSON.stringify(sessions), JSON.stringify(panes))
    return rows.some(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        (!('assignee_orca_session_id' in row) ||
          typeof row.assignee_orca_session_id !== 'string' ||
          !isChatDeleted(row.assignee_orca_session_id))
    )
  }
  const seen = new Set<string>([current])
  let pendingPaneKey: string | null = null
  while (true) {
    let row: unknown
    if (pendingPaneKey === null) {
      const sessions = chatClearChainSessionIds(current, seen.size === 1 ? sessionId : undefined)
      const panes = sessions.map(chatPaneKey)
      // Later assignments do not change which chat started a structured worker.
      row = db.db
        .prepare(`SELECT creator_orca_session_id, creator_pane_key FROM dispatch_contexts
           WHERE assignee_orca_session_id = ? AND process_incarnation = ?
           ORDER BY rowid LIMIT 1`)
        .get(current, structuredWorkerProcessIncarnation(current))
      if (!row) {
        if (isStarter(sessions, panes)) {
          return current
        }
        row = db.db
          .prepare(
            `SELECT creator_orca_session_id, creator_pane_key FROM dispatch_contexts
           WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?1))
              OR assignee_pane_key IN (SELECT value FROM json_each(?2))
           ORDER BY rowid DESC LIMIT 1`
          )
          .get(JSON.stringify(sessions), JSON.stringify(panes))
      }
      if (!row || typeof row !== 'object') {
        return current
      }
    } else {
      row = db.db
        .prepare(
          `SELECT creator_orca_session_id, creator_pane_key FROM dispatch_contexts
           WHERE assignee_pane_key = ?
           ORDER BY rowid DESC LIMIT 1`
        )
        .get(pendingPaneKey)
      if (!row || typeof row !== 'object') {
        return undefined
      }
    }
    const creatorSession =
      'creator_orca_session_id' in row &&
      typeof row.creator_orca_session_id === 'string' &&
      row.creator_orca_session_id.length > 0
        ? row.creator_orca_session_id
        : null
    const creatorPane =
      'creator_pane_key' in row &&
      typeof row.creator_pane_key === 'string' &&
      row.creator_pane_key.length > 0
        ? row.creator_pane_key
        : null
    const resolvedCreator =
      creatorSession ?? (creatorPane ? chatPaneKeySessionId(creatorPane) : null)
    if (resolvedCreator) {
      const next = rootOf(resolvedCreator)
      if (seen.has(next)) {
        return undefined
      }
      seen.add(next)
      current = next
      pendingPaneKey = null
      continue
    }
    if (!creatorPane || seen.has(`pane:${creatorPane}`)) {
      return undefined
    }
    seen.add(`pane:${creatorPane}`)
    pendingPaneKey = creatorPane
  }
}

/** Lineage + durable `botOwner` stamping from the actor issuing a create. */
export class BotWorktreeLineageController extends RuntimeWorktreeLineageController {
  private readonly botDeps: BotLineageDeps

  /** A runtime's controller reads session claims as acting sessions, refusing other hosts' ids. */
  static forRuntime(
    runtime: Parameters<typeof readActingSessionWorkspaceKey>[0],
    deps: LineageDeps
  ): BotWorktreeLineageController {
    return new BotWorktreeLineageController({
      ...deps,
      readBotWorkspacePlace: (id, host) =>
        readHostBotWorkspacePlace(deps.getStore(), id, host, () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forRuntime is called only on OrcaRuntimeService.
          loadedBotGroupHomeFolderIds(runtime as unknown as OrcaRuntimeService)
        ),
      getSessionWorkspaceKey: (id) => readActingSessionWorkspaceKey(runtime, id, 'worktree.create'),
      groupHomeMemberBot: (key, sessionId) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forRuntime is called only on OrcaRuntimeService.
        groupHomeMemberBot(runtime as unknown as OrcaRuntimeService, key, sessionId),
      resolveOriginChatSessionId: (sessionId) =>
        resolveVisibleOriginChatSessionId(sessionId, deps.getDb)
    })
  }

  constructor(deps: BotLineageDeps) {
    super(deps)
    this.botDeps = deps
  }

  override async resolveActorBotOwner(
    workspaceId: string,
    callerAgentSessionId?: string
  ): Promise<WorkspaceBotOwner | undefined> {
    const actor = await resolveBotOwnerForActorWorkspace(workspaceId, callerAgentSessionId, {
      getStore: () => this.botDeps.getStore(),
      readStoreInstallationId: () => this.readStoreInstallationId(),
      groupHomeMemberBot: this.botDeps.groupHomeMemberBot,
      resolveOriginChatSessionId: this.botDeps.resolveOriginChatSessionId
    })
    return actor?.botOwner
  }

  override async resolveCreate(
    rawInput?: WorktreeLineageInput,
    childHostId?: ExecutionHostId
  ): Promise<WorktreeLineageResolution> {
    const input = await this.withChatSessionParent(rawInput)
    const botCaller = await resolveBotCaller(input, {
      deps: {
        getStore: () => this.botDeps.getStore(),
        getSessionWorkspaceKey: (id) => this.botDeps.getSessionWorkspaceKey(id),
        readStoreInstallationId: () => this.readStoreInstallationId(),
        groupHomeMemberBot: this.botDeps.groupHomeMemberBot,
        resolveOriginChatSessionId: this.botDeps.resolveOriginChatSessionId
      },
      resolveParent: (selector) => this.resolveParent(selector),
      showCallerTerminal: (handle) => this.botDeps.showTerminal(handle)
    })
    if (!botCaller || !input) {
      return super.resolveCreate(input, childHostId)
    }
    const baseInput = botCaller.home
      ? (({ cwdParentAmbiguous: _ambiguous, ...unambiguous }) => unambiguous)(input)
      : input
    const resolution = await super.resolveCreate(baseInput, childHostId)
    const placed = botCaller.home
      ? enforceCreateLineageHostBoundary(
          botCreatedLineage(resolution, botCaller, input),
          childHostId
        )
      : resolution
    const botOwner = botCaller.botOwner
      ? input.noParent === true
        ? (({ originChatSessionId: _origin, ...rest }) => ({
            ...rest,
            placement: 'top-level' as const
          }))(botCaller.botOwner)
        : botCaller.botOwner
      : undefined
    const provenance = resolution.orchestrationProvenance
    return {
      ...placed,
      ...(botOwner ? { botOwner } : {}),
      ...(provenance ? { orchestrationProvenance: provenance } : {})
    }
  }

  /** A chat's CLI has no pane env, so its own workspace, read from the session record, stands in for it. */
  private async withChatSessionParent(
    input: WorktreeLineageInput | undefined
  ): Promise<WorktreeLineageInput | undefined> {
    if (
      !input?.callerAgentSessionId ||
      input.noParent === true ||
      input.envParentWorkspace ||
      input.parentWorkspace ||
      input.parentWorktree ||
      input.crossStoreParent
    ) {
      return input
    }
    const workspaceId = await this.botDeps
      .getSessionWorkspaceKey(input.callerAgentSessionId)
      .catch(() => undefined)
    return workspaceId ? { ...input, envParentWorkspace: workspaceKeyOfRow(workspaceId) } : input
  }
}
