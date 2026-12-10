import type { AssistantChatRow, AssistantRecord } from '../../shared/assistants/assistant-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type AssistantChatsRuntime = Pick<
  OrcaRuntimeService,
  | 'ensureStructuredAgentSessionHost'
  | 'publishStructuredAgentSessionTab'
  | 'chatTabPersonOf'
  | 'prepareStructuredAgentSessionRevealWorkspace'
>

/** The chats in an assistant's folder workspace, open or closed; a closed one that never got a turn
 *  or a name is left out. */
export async function listAssistantChats(
  runtime: AssistantChatsRuntime,
  assistant: AssistantRecord
): Promise<AssistantChatRow[]> {
  // The records live in the chat host, which opens lazily.
  // A chat host that can't start is an error the row can retry, not an empty history.
  await runtime.ensureStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!store) {
    throw new Error('assistant_chats_unavailable')
  }
  const workspaceId = folderWorkspaceKey(assistant.folderWorkspaceId)
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const visible = new Set(store.listVisibleSessionIds?.() ?? [])
  const rows = new Map<string, AssistantChatRow>()
  for (const record of store.listRecords()) {
    if (
      record.location.workspaceId !== workspaceId ||
      !isOrcaSessionId(record.sessionId) ||
      clearedInto(record) !== null
    ) {
      continue
    }
    const open = visible.has(record.sessionId)
    if (!open && !record.lastTurn && !record.conversationName) {
      continue
    }
    // Listed once per /clear lineage, under the live session a click should reveal.
    const lineage = rootOf(record.sessionId)
    const row: AssistantChatRow = {
      sessionId: record.sessionId,
      title: record.conversationName ?? null,
      lastActivityAt: record.lastTurn?.at ?? record.updatedAt,
      lastAsked: record.lastTurn?.prompt ?? null,
      open
    }
    const kept = rows.get(lineage)
    if (!kept || kept.lastActivityAt < row.lastActivityAt) {
      rows.set(lineage, row)
    }
  }
  return [...rows.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/** Gives one of the assistant's chats its tab back, reopening it (ACP `session/load` or
 *  `session/resume`) when its agent is no longer running. Publishes under the same workspace
 *  authority as `agentSession.reveal`, and only while the assistant is still pinned. */
export async function openAssistantChat(
  runtime: AssistantChatsRuntime,
  assistant: AssistantRecord,
  sessionId: string,
  stillPinned: () => boolean
): Promise<void> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  // The view the list reads, so a listed chat whose record is read-only still reveals.
  const listed = host?.deps.store.getConversation(sessionId)
  if (!host || listed?.location.workspaceId !== folderWorkspaceKey(assistant.folderWorkspaceId)) {
    throw new Error('assistant_chat_not_found')
  }
  const revealed = await host.revealSession(sessionId)
  const chatPerson = runtime.chatTabPersonOf(revealed.sessionId)
  const record = host.deps.store.getConversation(revealed.sessionId)
  if (chatPerson === 'no-one' || !record || record.location.workspaceId !== revealed.workspaceId) {
    throw new Error('assistant_chat_not_found')
  }
  const workspace = await runtime.prepareStructuredAgentSessionRevealWorkspace(record.location)
  let saving = Promise.resolve()
  try {
    const location = JSON.stringify(record.location)
    // Unpinned, moved or closed while the chat was reopening: it gets no tab.
    const current = () =>
      workspace.current() &&
      stillPinned() &&
      getStructuredAgentSessionHost() === host &&
      JSON.stringify(host.deps.store.getConversation(revealed.sessionId)?.location) === location
    const check = () => {
      workspace.check()
      if (!current()) {
        throw new Error('assistant_chat_not_found')
      }
    }
    check()
    await runtime.publishStructuredAgentSessionTab({
      person: chatPerson,
      workspaceAuthority: {
        check,
        current,
        committed: () => {},
        saving: (work) => {
          saving = work
        }
      },
      workspaceId: revealed.workspaceId,
      sessionId: revealed.sessionId,
      agent: revealed.agent,
      activate: true
    })
  } finally {
    void saving.finally(() => workspace.release())
  }
}
