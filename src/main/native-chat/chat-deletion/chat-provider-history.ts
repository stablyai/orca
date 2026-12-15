// Keeps provider history operations on the owning host and outside the Orca chat transaction.
import type {
  OrcaChatDeleteOptions,
  ProviderHistoryChange
} from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { dirname } from 'node:path'
import { resolveClaudeCommandAsync } from '../../codex-cli/command'
import { claudeHistoryWriterAbsent } from './claude-history-writer-status'
import { claudeProjectsRootDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { deleteAiVaultSessionForRemoteClient } from '../../ai-vault/deletion/host-session-delete'
import {
  applyCodexChatHistoryAction,
  availableCodexHistoryActions
} from '../../codex/history/cleanup/codex-chat-provider-history'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { resolveSessionFilePath } from '../session-file-resolver'
import type { DeletedChat, DeletedChatConversation } from './deleted-chats'

import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Every provider conversation the chat's records name, as Session History rows them. */
export function chatConversations(
  records: readonly AgentSessionRecord[]
): DeletedChatConversation[] {
  const conversations = new Map<string, DeletedChatConversation>()
  for (const { provider, providerHandleChain } of records) {
    const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
    for (const link of providerHandleChain) {
      const providerSessionId = history ? history.rowSessionId(link) : link.handle.nativeId
      conversations.set(`${provider}\0${providerSessionId}`, { provider, providerSessionId })
    }
  }
  return [...conversations.values()]
}

export function historyIsExclusive(
  records: readonly AgentSessionRecord[],
  sessionIds: readonly string[],
  conversations: readonly DeletedChatConversation[]
): boolean {
  const lineage = new Set(sessionIds)
  const expected = new Set(
    conversations.map(({ provider, providerSessionId }) => `${provider}\0${providerSessionId}`)
  )
  return !records.some(
    (record) =>
      !lineage.has(record.sessionId) &&
      (chatConversations([record]).some(({ provider, providerSessionId }) =>
        expected.has(`${provider}\0${providerSessionId}`)
      ) ||
        record.providerHandleChain.some((link) =>
          conversations.some(
            ({ provider, providerSessionId }) =>
              provider === record.provider &&
              (link.forkedFromKey === `codex:${JSON.stringify(providerSessionId)}` ||
                (provider === 'claude' &&
                  link.forkedFromKey?.startsWith(`claude:[${JSON.stringify(providerSessionId)},`)))
          )
        ))
  )
}

export function eligibleHistoryActions(
  records: readonly AgentSessionRecord[],
  conversations: readonly DeletedChatConversation[]
): readonly ProviderHistoryChange[] {
  const provider = conversations[0]?.provider
  if (
    !provider ||
    records.some((record) => record.location.wslDistro !== null || record.provider !== provider) ||
    conversations.some(
      ({ provider: candidate, providerSessionId }) =>
        candidate !== provider || !UUID_PATTERN.test(providerSessionId)
    )
  ) {
    return []
  }
  if (provider === 'codex') {
    return ['archive', 'delete']
  }
  return provider === 'claude' ? ['delete'] : []
}

export async function availableHistoryOptions(
  runtime: OrcaRuntimeService,
  records: readonly AgentSessionRecord[],
  conversations: readonly DeletedChatConversation[],
  requestedAction?: ProviderHistoryChange
): Promise<OrcaChatDeleteOptions> {
  const eligible = eligibleHistoryActions(records, conversations)
  if (eligible.length === 0 || (requestedAction && !eligible.includes(requestedAction))) {
    return { actions: [] }
  }
  const ids = [...new Set(conversations.map(({ providerSessionId }) => providerSessionId))]
  try {
    if (!eligible.includes('archive')) {
      for (const id of ids) {
        if ((await claudeHistoryFiles(id)).size === 0) {
          return { actions: [] }
        }
      }
      return { actions: eligible }
    }
    return await availableCodexHistoryActions(
      runtime.requireStore().getSettings(),
      ids,
      requestedAction
    )
  } catch {
    return { actions: [], historyCheckUnavailable: true }
  }
}

async function claudeHistoryFiles(id: string): Promise<Map<string, string[]>> {
  const candidates = await Promise.all(
    claudeProjectsRootDirs({}).map(async (root) => ({
      filePath: await resolveSessionFilePath('claude', id, {
        claudeProjectsDir: root,
        strictErrors: true
      }),
      configHome: dirname(root)
    }))
  )
  const files = new Map<string, string[]>()
  for (const { filePath, configHome } of candidates) {
    if (filePath !== null) {
      files.set(filePath, [...(files.get(filePath) ?? []), configHome])
    }
  }
  return files
}

async function deleteClaudeHistory(ids: readonly string[], stillExclusive: () => boolean) {
  const program = await resolveClaudeCommandAsync()
  for (const id of ids) {
    const files = await claudeHistoryFiles(id)
    const configHomes = [...new Set([...files.values()].flat())]
    for (const filePath of files.keys()) {
      if (
        !(await claudeHistoryWriterAbsent(program, configHomes, filePath, id)) ||
        !stillExclusive() ||
        (
          await deleteAiVaultSessionForRemoteClient({
            agent: 'claude',
            sessionId: id,
            filePath
          })
        ).outcome !== 'deleted'
      ) {
        return false
      }
    }
  }
  return true
}

const cleanupRuns = new WeakMap<DeletedChat, Promise<boolean>>()

export function applyDeletedChatProviderHistory(
  runtime: OrcaRuntimeService,
  chat: DeletedChat,
  action: ProviderHistoryChange,
  stillExclusive: () => boolean
): Promise<boolean> {
  const existing = cleanupRuns.get(chat)
  if (existing) {
    return existing
  }
  const task = (async () => {
    const provider = chat.conversations[0]?.provider
    const ids = [...new Set(chat.conversations.map(({ providerSessionId }) => providerSessionId))]
    if (
      ids.length === 0 ||
      !stillExclusive() ||
      chat.conversations.some(
        (entry) => entry.provider !== provider || !UUID_PATTERN.test(entry.providerSessionId)
      )
    ) {
      return false
    }
    if (provider === 'codex') {
      return applyCodexChatHistoryAction(
        runtime.requireStore().getSettings(),
        ids,
        action,
        stillExclusive
      )
    }
    return provider === 'claude' && action === 'delete'
      ? deleteClaudeHistory(ids, stillExclusive)
      : false
  })()
    .catch((error: unknown) => {
      console.warn('[chat-delete] saved agent session cleanup did not complete', error)
      return false
    })
    .then((complete) => {
      if (!complete) {
        cleanupRuns.delete(chat)
      }
      return complete
    })
  cleanupRuns.set(chat, task)
  return task
}
