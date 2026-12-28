import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRewindFork } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { CopyStructuredAgentSessionConversation } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import { createZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import { asJsonRecord, readNonEmptyString } from '../../app-server/zcode-json-record'
import {
  buildZcodeProviderRuntimeHeadersReply,
  pushZcodeAccountConfig,
  readZcodeChatCredentials,
  type ZcodePlanCredentials
} from '../credentials/zcode-account-config-push'
import { resolveZcodeRuntime, zcodeInheritedEnvToDelete } from '../launch/zcode-runtime-resolution'

const FORK_TIMEOUT_MS = 30_000

type ZcodeMessageEntry = {
  id: string
  role: string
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
    if (id && role) {
      result.push({ id, role })
    }
  }
  return result
}

export type ZcodeConversationCopyDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
}

async function withDisposableZcodeBackend<T>(
  deps: ZcodeConversationCopyDeps,
  workspacePath: string,
  accountHomePath: string | undefined,
  signal: AbortSignal | undefined,
  run: (conn: ReturnType<typeof createZcodeAppServerConnection>) => Promise<T>
): Promise<T> {
  const baseEnv = await deps.resolveEnvironment()
  const commandSettings = deps.resolveCommandSettings?.() ?? {}
  const runtime = await resolveZcodeRuntime(baseEnv, commandSettings)
  let credentials: ZcodePlanCredentials | null = null

  const explicitSessionDb =
    baseEnv.ZCODE_SESSION_DB_PATH?.trim() || baseEnv.ZCODE_SESSION_DB?.trim()
  const env: Record<string, string> = {
    ...baseEnv,
    ...runtime.extraEnv,
    ...(accountHomePath
      ? {
          ZCODE_STORAGE_DIR: accountHomePath,
          ZCODE_SESSION_DB_PATH:
            explicitSessionDb || join(accountHomePath, 'cli', 'db', 'db.sqlite')
        }
      : {})
  }
  for (const key of zcodeInheritedEnvToDelete(baseEnv)) {
    delete env[key]
  }

  const connection = createZcodeAppServerConnection(
    {
      command: runtime.command,
      args: [...runtime.prefixArgs, 'app-server', '--stdio'],
      cwd: workspacePath,
      env
    },
    {
      onRequest: (method, params, id) => {
        if (method === 'session/requestRuntimePreferences') {
          connection.respond(id, {
            askUserQuestionAutoResolutionEnabled: false,
            memoryEnabled: false,
            nativeSearchEnhancementsEnabled: false,
            toolSearchMode: 'off',
            totalTokensReminderEnabled: false,
            agentAlwaysBackgroundEnabled: true
          })
          return
        }
        if (method === 'session/readReplyLanguage') {
          connection.respond(id, { language: 'en' })
          return
        }
        if (method === 'interaction/requestProviderRuntimeHeaders') {
          connection.respond(
            id,
            buildZcodeProviderRuntimeHeadersReply(params, credentials).response
          )
          return
        }
        connection.respondWithError(id, -32601, `Unsupported request during fork: ${method}`)
      }
    },
    { lifetime: 'one-shot' }
  )

  try {
    await connection.spawned
    credentials = await readZcodeChatCredentials(baseEnv, {
      ...(commandSettings.zcodePlanSite ? { preferredSite: commandSettings.zcodePlanSite } : {}),
      ...(runtime.appVersion ? { appVersion: runtime.appVersion } : {})
    })
    if (runtime.kind === 'desktop-bundle') {
      await pushZcodeAccountConfig(connection, credentials, signal)
    }
    return await run(connection)
  } finally {
    await connection.close({ grace: 'brief' }).catch(() => {})
  }
}

export function createZcodeConversationCopier(
  deps: ZcodeConversationCopyDeps
): CopyStructuredAgentSessionConversation {
  return async (input) => {
    const workspacePath = await deps.resolveWorkspacePath(input.identity.workspaceId)
    const homePath = agentSessionAccountHomePath(input.accountHome) ?? undefined

    return withDisposableZcodeBackend(deps, workspacePath, homePath, input.signal, async (conn) => {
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
        { timeoutMs: FORK_TIMEOUT_MS, signal: input.signal }
      )
      const messagesResult = await conn.request(
        'session/messages',
        { sessionId: input.providerSessionId },
        { timeoutMs: FORK_TIMEOUT_MS, signal: input.signal }
      )
      const messages = extractMessages(messagesResult)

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
            { timeoutMs: FORK_TIMEOUT_MS, signal: input.signal }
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
      } else if (messages.length > 0) {
        messageId = messages.at(-1)!.id
      }

      const forked = await conn.request<{
        forkedSessionId?: string
        session?: { sessionId?: string }
        sessionId?: string
      }>(
        'session/fork',
        {
          sessionId: input.providerSessionId,
          target: messageId ? { kind: 'message', messageId } : { kind: 'latestCheckpoint' }
        },
        { timeoutMs: FORK_TIMEOUT_MS, signal: input.signal }
      )
      const forkedSessionId =
        forked?.forkedSessionId ?? forked?.session?.sessionId ?? forked?.sessionId
      if (!forkedSessionId) {
        throw new Error('ZCode session/fork did not return a forked sessionId')
      }

      const keptIds = messageId
        ? messages.slice(0, messages.findIndex((m) => m.id === messageId) + 1).map((m) => m.id)
        : messages.map((m) => m.id)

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
    const homePath = agentSessionAccountHomePath(input.record.accountHome)

    try {
      return await withDisposableZcodeBackend(
        deps,
        workspacePath,
        homePath ?? undefined,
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
          const messagesResult = await conn.request(
            'session/messages',
            { sessionId: head.nativeId },
            { timeoutMs: FORK_TIMEOUT_MS }
          )
          const messages = extractMessages(messagesResult)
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
          const forked = await conn.request<{
            forkedSessionId?: string
            session?: { sessionId?: string }
            sessionId?: string
          }>(
            'session/fork',
            {
              sessionId: head.nativeId,
              target: { kind: 'message', messageId: keepThroughId }
            },
            { timeoutMs: FORK_TIMEOUT_MS }
          )
          const forkedSessionId =
            forked?.forkedSessionId ?? forked?.session?.sessionId ?? forked?.sessionId
          if (!forkedSessionId) {
            return { ok: false as const, reason: 'provider-refused' as const }
          }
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
