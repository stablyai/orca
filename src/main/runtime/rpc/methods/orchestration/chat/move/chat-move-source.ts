import { errorMessage } from '#shared/errors/error-message'
import { markChatMovedAway } from './chat-moved-away'
import { mobileChatTabId } from '../../../../../session-tabs/chat/agent-session-tab-identity'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { ChatMoveSource } from '#shared/rpc-contract/orchestration/orchestration-chat-move-params'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveSessionFilePath } from '../../../../../../native-chat/session-file-resolver'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'

export type ChatMoveSourceParams = z.infer<typeof ChatMoveSource>

/** What a move carries of a chat, read where it runs. */
export type DescribedChat = {
  agent: 'claude' | 'codex'
  providerSession: AgentProviderSessionMetadata & { transcriptPath: string }
  worktreeId: string
  worktreePath: string
  /** The chat is in a turn. */
  busy: boolean
  name: string | null
  options: Record<string, string> | null
  /** Ends the chat here for this move; its record and transcript stay. */
  stop: (dispatchId: string) => Promise<void>
}

const NO_EFFECTS = { effectsApplied: false } as const

function movableAgent(agent: unknown): 'claude' | 'codex' | null {
  return agent === 'claude' || agent === 'codex' ? agent : null
}

function refuse(message: string): never {
  throw new OrchestrationError(
    'invalid_argument',
    `${message} No effects were applied.`,
    NO_EFFECTS
  )
}

function worktreePathOf(worktreeId: string): string {
  // A folder workspace has no git work to carry; only worktree chats move.
  const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return path ?? refuse('Only a chat in a project worktree can move to another host.')
}

export async function describeChatSource(
  runtime: OrcaRuntimeService,
  source: ChatMoveSourceParams
): Promise<DescribedChat> {
  return source.kind === 'chat'
    ? describeNativeChat(runtime, source.sessionId)
    : describeTerminalChat(runtime, source.paneKey, source.worktreeId)
}

async function describeNativeChat(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<DescribedChat> {
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(sessionId) ?? null
  if (!host || !record) {
    throw new OrchestrationError(
      'session_not_found',
      `Chat ${sessionId} is not on this host. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const agent = movableAgent(record.provider)
  if (!agent) {
    refuse(`A ${record.provider} chat cannot move; only Claude and Codex chats can.`)
  }
  if (record.location.workspaceKind !== 'git-worktree' || record.location.wslDistro) {
    refuse('Only a chat in a project worktree on this host can move to another host.')
  }
  const handle = record.providerHandleChain.at(-1)?.handle
  if (!handle?.nativeId) {
    refuse('The chat has no conversation to carry yet; send it a message first.')
  }
  const worktreeId = record.location.workspaceId
  const worktreePath = worktreePathOf(worktreeId)
  const transcriptPath = await resolveSessionFilePath(agent, handle.nativeId, {
    cwd: worktreePath
  })
  if (!transcriptPath) {
    refuse('The chat has no transcript on this host to carry.')
  }
  const options = {
    ...record.options,
    ...(record.permissionMode ? { permissionMode: record.permissionMode } : {})
  }
  return {
    agent,
    providerSession: {
      key: agent === 'claude' ? 'session_id' : 'conversation_id',
      id: handle.nativeId,
      transcriptPath,
      cwd: worktreePath
    },
    worktreeId,
    worktreePath,
    busy: record.lastTurn?.state === 'open',
    name: record.conversationName ?? null,
    options: Object.keys(options).length > 0 ? options : null,
    stop: async (dispatchId) => {
      await markChatMovedAway({ sessionId, providerSessionId: handle.nativeId, dispatchId })
      // The chat continues elsewhere: its tab here goes, on every client, so no one types into it.
      await runtime.parts.tabClose
        .closeMobileSessionTab(`id:${worktreeId}`, mobileChatTabId(sessionId), {
          person: runtime.parts.chats.chatTabPerson(sessionId),
          reason: 'user'
        })
        .then((closed) => closed.refused && closed.refusalReason)
        .catch((error: unknown) => errorMessage(error))
        .then((refusal) => {
          if (refusal) {
            console.warn('[chat-move] the moved chat kept its tab here', refusal)
          }
        })
      if (host.hasSession(sessionId)) {
        await host.close(sessionId, 'user-close')
      }
      await host.tabs.setSessionTabVisibility(sessionId, false).catch(() => undefined)
    }
  }
}

async function describeTerminalChat(
  runtime: OrcaRuntimeService,
  paneKey: string,
  worktreeId: string
): Promise<DescribedChat> {
  const row = runtime.parts.agents
    .getAgentProviderSessionRows()
    .find(
      (candidate) =>
        candidate.paneKey === paneKey &&
        candidate.worktreeId === worktreeId &&
        !candidate.connectionId &&
        candidate.providerSession?.id
    )
  const agent = movableAgent(row?.agentType)
  const providerSession = row?.providerSession
  if (!row || !agent || !providerSession) {
    refuse('The terminal runs no Claude or Codex conversation on this host to move.')
  }
  const worktreePath = worktreePathOf(worktreeId)
  const transcriptPath = await resolveSessionFilePath(agent, providerSession.id, {
    cwd: providerSession.cwd ?? worktreePath,
    ...(providerSession.transcriptPath ? { transcriptPath: providerSession.transcriptPath } : {})
  })
  if (!transcriptPath) {
    refuse('The terminal conversation has no transcript on this host to carry.')
  }
  return {
    agent,
    providerSession: { ...providerSession, transcriptPath },
    worktreeId,
    worktreePath,
    busy: row.state === 'working',
    name: null,
    options: null,
    stop: async () => {
      const pane = runtime.parts.queries.resolveTerminalPane(paneKey, worktreeId)
      await runtime.parts.tabClose.closeTerminal(pane.handle)
    }
  }
}
