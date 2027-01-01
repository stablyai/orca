import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRewindFork } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { CopyStructuredAgentSessionConversation } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import {
  closeDisposableZcodeServer,
  createZcodeAppServerConnection
} from '../../app-server/zcode-app-server-connection'
import { asJsonRecord, readNonEmptyString } from '../../app-server/zcode-json-record'
import { buildZcodeProviderRuntimeHeadersReply } from '../credentials/zcode-account-config-push'
import { zcodeSessionStorage } from '../launch/zcode-session-storage'
import { resolveZcodeAppServer } from '../launch/zcode-app-server-launch'
import { zcodeRuntimePreferences } from '../launch/zcode-runtime-preferences'

const FORK_TIMEOUT_MS = 30_000
const DISCARD_TIMEOUT_MS = 5_000

type ZcodeMessageEntry = {
  id: string
  role: string
  hidden: boolean
  createdAt: number | null
}

function extractMessages(raw: unknown): ZcodeMessageEntry[] {
  const rawRec = asJsonRecord(raw)
  const list = Array.isArray(rawRec?.messages) ? rawRec.messages : Array.isArray(raw) ? raw : []
  const result: ZcodeMessageEntry[] = []
  for (const item of list) {
    const rec = asJsonRecord(item)
    if (!rec) {
      continue
    }
    const info = asJsonRecord(rec.info)
    const id =
      readNonEmptyString(info?.messageId) ??
      readNonEmptyString(info?.id) ??
      readNonEmptyString(rec.messageId) ??
      readNonEmptyString(rec.id) ??
      ''
    const role = readNonEmptyString(info?.role) ?? readNonEmptyString(rec.role) ?? ''
    const createdAt = asJsonRecord(info?.time)?.created
    if (id && role) {
      result.push({
        id,
        role,
        hidden: asJsonRecord(info?.semantics)?.transcriptVisibility === 'hidden',
        createdAt: typeof createdAt === 'number' ? createdAt : null
      })
    }
  }
  return result
}

type ZcodeConnection = ReturnType<typeof createZcodeAppServerConnection>

/** `all` includes ZCode's hidden runtime reminders, which it records as user messages inside a turn. */
async function readZcodeMessages(conn: ZcodeConnection, sessionId: string, signal?: AbortSignal) {
  const all = extractMessages(
    await conn.request('session/messages', { sessionId }, { timeoutMs: FORK_TIMEOUT_MS, signal })
  )
  return { all, visible: all.filter((message) => !message.hidden) }
}

async function requestZcodeFork(
  conn: ZcodeConnection,
  sessionId: string,
  messageId: string,
  signal?: AbortSignal
): Promise<string> {
  const forked = await conn.request<{
    forkedSessionId?: string
    session?: { sessionId?: string }
    sessionId?: string
  }>(
    'session/fork',
    { sessionId, target: { kind: 'message', messageId } },
    { timeoutMs: FORK_TIMEOUT_MS, signal }
  )
  const forkedSessionId = forked?.forkedSessionId ?? forked?.session?.sessionId ?? forked?.sessionId
  if (!forkedSessionId) {
    throw new Error('ZCode session/fork did not return a forked sessionId')
  }
  return forkedSessionId
}

/** A fork gives its messages new IDs but keeps their order, role and creation time. */
function copiedMessageId(
  source: readonly ZcodeMessageEntry[],
  copy: readonly ZcodeMessageEntry[],
  messageId: string
): string | undefined {
  const original = source.find((message) => message.id === messageId)
  if (!original || original.createdAt === null) {
    return undefined
  }
  const matches = (message: ZcodeMessageEntry) =>
    message.role === original.role &&
    message.hidden === original.hidden &&
    message.createdAt === original.createdAt
  return copy.filter(matches)[source.filter(matches).indexOf(original)]?.id
}

/**
 * Fork through `messageId` without touching the workspace. ZCode's `session/fork` also undoes on disk
 * every file change made after its target. A full copy has nothing to undo and carries no file
 * history, so cutting that copy leaves the files alone.
 */
async function forkZcodeConversationOnly(
  conn: ZcodeConnection,
  input: {
    sessionId: string
    messageId: string
    messages: readonly ZcodeMessageEntry[]
    workspacePath: string
    signal?: AbortSignal
  }
): Promise<string> {
  const { sessionId, messageId, messages, workspacePath, signal } = input
  const lastId = messages.at(-1)!.id
  const fullCopyId = await requestZcodeFork(conn, sessionId, lastId, signal)
  if (messageId === lastId) {
    return fullCopyId
  }
  try {
    const copied = await readZcodeMessages(conn, fullCopyId, signal)
    const copiedId = copiedMessageId(messages, copied.all, messageId)
    if (!copiedId) {
      throw new Error('ZCode copied the conversation without the fork point')
    }
    return await requestZcodeFork(conn, fullCopyId, copiedId, signal)
  } finally {
    // Best effort: ZCode 3.11 only closes it, which leaves an extra chat in ZCode's own list.
    await conn
      .request(
        'v4/command',
        {
          workspace: { workspaceKey: `local:${workspacePath}`, workspacePath },
          commandId: randomUUID(),
          clientId: 'orca',
          sessionId: fullCopyId,
          type: 'deleteSession',
          issuedAt: Date.now(),
          payload: {}
        },
        { timeoutMs: DISCARD_TIMEOUT_MS }
      )
      .catch(() => {})
  }
}

type ZcodeConversationCopyDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  openConnection?: typeof createZcodeAppServerConnection
}

async function withDisposableZcodeBackend<T>(
  deps: ZcodeConversationCopyDeps,
  workspacePath: string,
  accountHome: AgentSessionAccountHome,
  signal: AbortSignal | undefined,
  run: (conn: ZcodeConnection) => Promise<T>
): Promise<T> {
  const baseEnv = await deps.resolveEnvironment()
  const commandSettings = deps.resolveCommandSettings?.() ?? {}
  const {
    command,
    args,
    env: serverEnv,
    envToDelete,
    account,
    unknownPreferences
  } = await resolveZcodeAppServer(baseEnv, commandSettings)

  const env = { ...serverEnv, ...zcodeSessionStorage(accountHome, baseEnv) }

  const connect = deps.openConnection ?? createZcodeAppServerConnection
  const connection = connect(
    {
      command,
      args,
      envToDelete,
      cwd: workspacePath,
      env
    },
    {
      onRequest: (method, params, id) => {
        if (method === 'session/requestRuntimePreferences') {
          connection.respond(id, zcodeRuntimePreferences(unknownPreferences))
          return
        }
        if (method === 'session/readReplyLanguage') {
          connection.respond(id, { language: null })
          return
        }
        if (method === 'interaction/requestProviderRuntimeHeaders') {
          connection.respond(id, buildZcodeProviderRuntimeHeadersReply(params, account).response)
          return
        }
        if (method === 'interaction/requestOfficialMcpAuthHeaders') {
          connection.respondWithError(id, -32000, 'Official MCP auth is unavailable during fork')
          return
        }
        connection.respondWithError(id, -32601, `Unsupported request during fork: ${method}`)
      }
    },
    { lifetime: 'one-shot' }
  )

  try {
    await connection.spawned
    await account?.push(connection, signal)
    return await run(connection)
  } finally {
    await closeDisposableZcodeServer(connection)
  }
}

export function createZcodeConversationCopier(
  deps: ZcodeConversationCopyDeps
): CopyStructuredAgentSessionConversation {
  return async (input) => {
    const workspacePath = await deps.resolveWorkspacePath(input.identity.workspaceId)

    const { accountHome, signal } = input
    return withDisposableZcodeBackend(deps, workspacePath, accountHome, signal, async (conn) => {
      // Materialize the source session on this disposable server before reading messages or forking.
      await conn.request(
        'session/resume',
        {
          sessionId: input.providerSessionId,
          workspace: {
            workspaceKey: `local:${workspacePath}`,
            workspacePath
          }
        },
        { timeoutMs: FORK_TIMEOUT_MS, signal }
      )
      const { all, visible: messages } = await readZcodeMessages(
        conn,
        input.providerSessionId,
        signal
      )

      let messageId: string | undefined
      if (input.checkpoint?.beforeMessage?.uuid) {
        const idx = messages.findIndex((m) => m.id === input.checkpoint?.beforeMessage?.uuid)
        if (idx === -1) {
          throw new Error('ZCode fork checkpoint message not found')
        }
        if (idx === 0) {
          const freshSessionId = `sess_${randomUUID()}`
          await conn.request(
            'session/create',
            {
              sessionId: freshSessionId,
              workspace: {
                workspaceKey: `local:${workspacePath}`,
                workspacePath
              }
            },
            { timeoutMs: FORK_TIMEOUT_MS, signal }
          )
          return {
            sessionId: freshSessionId,
            coverage: {
              unit: 'zcode-message',
              ids: []
            }
          }
        }
        messageId = messages[idx - 1]!.id
      } else if (input.checkpoint?.throughMessage?.uuid) {
        const idx = messages.findIndex((m) => m.id === input.checkpoint?.throughMessage?.uuid)
        if (idx === -1) {
          throw new Error('ZCode fork checkpoint message not found')
        }
        messageId = messages[idx]!.id
      } else if (input.checkpoint?.rootMessage?.uuid) {
        const rootIdx = messages.findIndex((m) => m.id === input.checkpoint?.rootMessage?.uuid)
        if (rootIdx === -1) {
          throw new Error('ZCode fork checkpoint message not found')
        }
        let endIdx = rootIdx
        for (let i = rootIdx + 1; i < messages.length; i += 1) {
          if (messages[i]!.role === 'user') {
            break
          }
          endIdx = i
        }
        messageId = messages[endIdx]!.id
      } else if (input.checkpoint) {
        throw new Error('ZCode fork checkpoint has no provider message')
      } else {
        messageId = messages.at(-1)?.id
      }
      if (!messageId) {
        throw new Error('ZCode conversation has no messages to fork')
      }

      const forkedSessionId = await forkZcodeConversationOnly(conn, {
        sessionId: input.providerSessionId,
        messageId,
        messages: all,
        workspacePath,
        signal
      })
      const keptIds = messages
        .slice(0, messages.findIndex((m) => m.id === messageId) + 1)
        .map((m) => m.id)

      return {
        sessionId: forkedSessionId,
        coverage: {
          unit: 'zcode-message',
          ids: keptIds
        }
      }
    })
  }
}

export function createZcodeForkForRewind(deps: ZcodeConversationCopyDeps) {
  return async (input: {
    record: AgentSessionRecord
    beforeMessage: { sessionId: string; uuid: string }
    rewindOperationId: string
  }): Promise<
    { ok: true; fork: AgentSessionRewindFork } | { ok: false; reason: AgentSessionRewindReason }
  > => {
    const head = agentSessionProviderHandleChainHead(input.record.providerHandleChain)?.handle
    if (!head?.nativeId) {
      return { ok: false, reason: 'invalid-target' }
    }
    const workspacePath = await deps.resolveWorkspacePath(input.record.location.workspaceId)

    try {
      return await withDisposableZcodeBackend(
        deps,
        workspacePath,
        input.record.accountHome,
        undefined,
        async (conn) => {
          // Materialize the source session on this disposable server before reading messages or forking.
          await conn.request(
            'session/resume',
            {
              sessionId: head.nativeId,
              workspace: {
                workspaceKey: `local:${workspacePath}`,
                workspacePath
              }
            },
            { timeoutMs: FORK_TIMEOUT_MS }
          )
          const { all, visible: messages } = await readZcodeMessages(conn, head.nativeId)
          const targetIdx = messages.findIndex((m) => m.id === input.beforeMessage.uuid)
          if (targetIdx === -1) {
            return { ok: false as const, reason: 'invalid-target' as const }
          }

          // Rewinding before the very first message yields a clean blank session.
          if (targetIdx === 0) {
            const freshSessionId = `sess_${randomUUID()}`
            await conn.request(
              'session/create',
              {
                sessionId: freshSessionId,
                workspace: {
                  workspaceKey: `local:${workspacePath}`,
                  workspacePath
                }
              },
              { timeoutMs: FORK_TIMEOUT_MS }
            )
            return {
              ok: true as const,
              fork: {
                sessionId: freshSessionId,
                sourceSessionId: head.nativeId,
                materialized: true,
                coverage: [],
                replacesSessionId: head.nativeId
              }
            }
          }

          const keepThroughId = messages[targetIdx - 1]!.id
          const forkedSessionId = await forkZcodeConversationOnly(conn, {
            sessionId: head.nativeId,
            messageId: keepThroughId,
            messages: all,
            workspacePath
          })
          return {
            ok: true as const,
            fork: {
              sessionId: forkedSessionId,
              sourceSessionId: head.nativeId,
              throughEntryId: keepThroughId,
              materialized: true,
              coverage: messages.slice(0, targetIdx).map((m) => m.id),
              replacesSessionId: head.nativeId
            }
          }
        }
      )
    } catch {
      return { ok: false, reason: 'provider-refused' }
    }
  }
}
