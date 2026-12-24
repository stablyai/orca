import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { historySqliteSource } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  isAiVaultAgent,
  type AiVaultAgent,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultPriorWorktreePaths } from '../../../shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import { aiVaultWorkspaceScopeRoot } from '../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import {
  resolveAiVaultSessionWorktreeInfo,
  type AiVaultSessionOwnerWorkspace
} from '../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { aiVaultSessionLogFilePath } from '../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { splitOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { PluginSessionHistoryInvocation } from '../../../shared/plugins/commands/plugin-session-history'
import { pluginHistorySessionId } from '../../../shared/plugins/workers/plugin-history-session-id'
import { extractString } from '../../../shared/text/trimmed-string'
import { historySelectionToken } from '../../ai-vault/listing/ai-vault-history-source'
import { aiVaultSessionListCacheGeneration } from '../../ai-vault/listing/cached-session-list'
import {
  sessionWithWorkspaceAliases,
  resolveAiVaultScopeRealPaths
} from '../../ai-vault/scope/session-scope-real-paths'
import { wslGatedStat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import type { PluginServiceOptions } from '../plugin-service-options'
import { pluginAgentWorkspaceListId } from '../events/plugin-event-workspace-id'

function unavailable(): never {
  throw new Error('The selected session is no longer current')
}

async function companionLogAvailable(agent: AiVaultAgent, path: string): Promise<boolean> {
  try {
    return (await wslGatedStat(path, 'scan')).isFile()
  } catch (error) {
    // These scanners can list metadata before the first message file exists.
    return (
      isDefinitiveAbsence(error) &&
      (agent === 'kiro' || agent === 'grok' || agent === 'cline' || agent === 'rovo')
    )
  }
}

export function historySelectionGuard(
  { historyToken, session, sourcePath }: PluginSessionHistoryInvocation,
  workspaces?: PluginServiceOptions['historyWorkspaces']
) {
  const journal = splitOrcaJournalSessionPath(sourcePath)
  const { agent, sessionId, chatId } = session

  function assertCurrent(): void {
    if (
      historySelectionToken(aiVaultSessionListCacheGeneration(), agent, sessionId, sourcePath) !==
        historyToken ||
      journal?.orcaSessionId !== chatId
    ) {
      unavailable()
    }
    if (chatId) {
      const store = peekOpenedAgentSessionRecordStore()
      if (!store || store.deletedChats.hasSession(chatId)) {
        unavailable()
      }
      const chat = store.getConversation(chatId)
      if (!chat || chat.location.executionHostId !== session.hostId || chat.provider !== agent) {
        unavailable()
      }
      if (
        session.workspaceId !== null &&
        pluginAgentWorkspaceListId(workspaces?.identities, chat.location.workspaceId, null) !==
          session.workspaceId
      ) {
        unavailable()
      }
      // A provider switch can replace the journal's native ID without invalidating the list.
      const head = agentSessionProviderHandleChainHead(chat.providerHandleChain)
      const nativeId = extractString(head?.handle.nativeId) ?? chatId
      if (pluginHistorySessionId({ agent, sessionId: nativeId }) !== sessionId) {
        unavailable()
      }
    }
  }

  async function verifySource(): Promise<void> {
    assertCurrent()
    if (journal) {
      return
    }
    if (!isAiVaultAgent(agent)) {
      unavailable()
    }
    try {
      const checkOwner =
        session.workspaceId === null
          ? undefined
          : await prepareOwnerCheck(workspaces, session.workspaceId)
      const row = await readHistorySource(agent, sourcePath, sessionId)
      if (row?.agent !== agent || pluginHistorySessionId(row) !== sessionId) {
        unavailable()
      }
      await checkOwner?.(row)
    } catch {
      unavailable()
    }
  }

  return { assertCurrent, verifySource }
}

function workspaceRoots(workspace: AiVaultSessionOwnerWorkspace): string[] {
  return [aiVaultWorkspaceScopeRoot(workspace), ...aiVaultPriorWorktreePaths(workspace)]
}

async function prepareOwnerCheck(
  workspaces: PluginServiceOptions['historyWorkspaces'],
  workspaceId: string
) {
  if (!workspaces) {
    unavailable()
  }
  const current = await workspaces.prepare()
  const selected = (worktrees: readonly AiVaultSessionOwnerWorkspace[]) => {
    const matches = worktrees.filter(
      ({ id }) => pluginAgentWorkspaceListId(workspaces.identities, id, null) === workspaceId
    )
    if (matches.length !== 1 || matches[0].isArchived) {
      unavailable()
    }
    return matches[0]
  }
  const initial = current()
  const root = aiVaultWorkspaceScopeRoot(selected(initial))
  const roots = new Set(initial.flatMap(workspaceRoots))
  return async (row: AiVaultSession) => {
    // A link can change targets while the source is being read without changing its root string.
    const scope = await resolveAiVaultScopeRealPaths([...roots])
    const worktrees = current()
    const workspace = selected(worktrees)
    const liveRoots = new Set(worktrees.flatMap(workspaceRoots))
    if (liveRoots.size !== roots.size || [...liveRoots].some((path) => !roots.has(path))) {
      unavailable()
    }
    const session = sessionWithWorkspaceAliases(row, scope)
    const owner = resolveAiVaultSessionWorktreeInfo({ session, worktrees, activeWorktreeId: null })
    if (
      owner?.status !== 'active' ||
      owner.ambiguousOwner ||
      owner.worktreeId !== workspace.id ||
      aiVaultWorkspaceScopeRoot(workspace) !== root
    ) {
      unavailable()
    }
  }
}

async function readHistorySource(
  agent: AiVaultAgent,
  sourcePath: string,
  sessionId: string
): Promise<AiVaultSession | null> {
  const sqlite = historySqliteSource(agent, sourcePath, sessionId)
  if (sqlite) {
    const { parseForHost } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn')
    return parseForHost({ ...sqlite, platform: process.platform })
  }
  const log = aiVaultSessionLogFilePath({ agent, filePath: sourcePath })
  const info = await wslGatedStat(sourcePath, 'scan')
  if (!info.isFile()) {
    unavailable()
  }
  if (log && log !== sourcePath && !(await companionLogAvailable(agent, log))) {
    unavailable()
  }
  // The same metadata path can now describe another session. Bypass the scan cache.
  const { parseAgentSessionFile } =
    await import('../../ai-vault/parsing/session-scanner-agent-parser')
  return parseAgentSessionFile(
    {
      agent,
      file: {
        path: sourcePath,
        mtimeMs: info.mtimeMs,
        modifiedAt: info.mtime.toISOString(),
        sizeBytes: info.size
      },
      codexHome: null
    },
    process.platform
  )
}
