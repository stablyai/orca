import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type {
  AiVaultListArgs,
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { aiVaultScanLimit } from '../../../shared/ai-vault/scanning/ai-vault-session-depth'
import { replacementItem } from '../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from '../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { join } from 'node:path'
import { OpenCodeServerHttp } from './opencode-server-http'
import { readOpenCodeServerHistory } from './opencode-server-data'
import { openCodeModelId, openCodeServerSession } from './opencode-server-updates'
import type { JournalReplacementItem } from '../../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import { agentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'

const sessionPage = lazyZodSchema(() =>
  z.object({
    data: z.array(
      openCodeServerSession.extend({
        title: z.string().optional(),
        parentID: z.string().optional(),
        time: z.object({ created: z.number(), updated: z.number(), idle: z.number().optional() }),
        tokens: z.object({ input: z.number(), output: z.number() }).optional()
      })
    ),
    cursor: z.object({ next: z.string().nullish() })
  })
)

function sessionPath(id: string): string {
  return `opencode-server:${id}`
}

export async function openCodeExternalHistory(
  url: string,
  args?: AiVaultListArgs,
  signal: AbortSignal = AbortSignal.timeout(25_000)
): Promise<AiVaultListResult> {
  const http = new OpenCodeServerHttp(url, process.env, signal)
  const scope = args?.scopePaths?.length ? createAiVaultScopeCwdMatcher(args.scopePaths) : null
  const sessions: AiVaultSession[] = []
  const limit = aiVaultScanLimit(args)
  const pageLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, limit)) : 100
  let cursor: string | null | undefined
  do {
    const query = new URLSearchParams({
      limit: String(pageLimit),
      ...(cursor ? { cursor } : { order: 'desc' })
    })
    const page = sessionPage.parse(await http.raw('GET', `/api/session?${query}`))
    for (const session of page.data) {
      const { id, location, model, parentID, time, title, tokens } = session
      if (parentID || (args?.scopeOnly && scope && !scope(location.directory))) {
        continue
      }
      const filePath = sessionPath(id)
      sessions.push({
        id: `local:opencode2:${id}:${filePath}`,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        executionHostPlatform: process.platform,
        agent: 'opencode2',
        sessionId: id,
        title: title || 'OpenCode session',
        cwd: location.directory,
        branch: null,
        model: model ? openCodeModelId(model) : null,
        filePath,
        codexHome: null,
        createdAt: new Date(time.created).toISOString(),
        updatedAt: new Date(time.updated).toISOString(),
        modifiedAt: new Date(time.updated).toISOString(),
        messageCount: time.idle !== undefined || (tokens?.input ?? 0) > 0 ? 1 : 0,
        totalTokens: (tokens?.input ?? 0) + (tokens?.output ?? 0),
        previewMessages: [],
        queuedMessageCount: 0,
        subagentTranscriptCount: 0,
        resumeCommand: '',
        subagent: null
      })
    }
    cursor = page.cursor.next
  } while (cursor && (scope || sessions.length < limit))
  return { sessions, issues: [], scannedAt: new Date().toISOString() }
}

export async function externalOpenCodeAdoption(
  url: string,
  id: string,
  workspace: string,
  agent: string
) {
  const sessionId = openCodeServerSession.shape.id.parse(id)
  const http = new OpenCodeServerHttp(url, process.env, AbortSignal.timeout(15_000))
  const session = openCodeServerSession
    .extend({ title: z.string().optional() })
    .parse(await http.json('GET', `/api/session/${sessionId}`))
  if (session.id !== sessionId) {
    throw new Error('OpenCode server responded with a different session ID')
  }
  const directory = session.location.directory
  const same =
    normalizeRuntimePathForComparison(directory) === normalizeRuntimePathForComparison(workspace)
  const nested = directory.split(/[\\/]/).some((segment) => segment === '.' || segment === '..')
    ? null
    : relativePathInsideRoot(workspace, directory)
  if (!same && !nested) {
    throw agentSessionRefusalError(
      'agent_session_identity_required',
      { reason: 'transcriptUnreadable', otherFolder: true },
      'This conversation belongs to another directory.'
    )
  }
  return {
    folder: nested ? join(workspace, nested) : workspace,
    title: session.title,
    readHistory: (signal?: AbortSignal) => externalOpenCodeHistoryItems(url, id, agent, signal)
  }
}

async function externalOpenCodeHistoryItems(
  url: string,
  id: string,
  agent: string,
  signal: AbortSignal = AbortSignal.timeout(30_000)
): Promise<JournalReplacementItem[]> {
  const http = new OpenCodeServerHttp(url, process.env, signal)
  const messages = new Map<string, NativeChatMessage>()
  let bytes = 0
  await readOpenCodeServerHistory(http, id, (update, metadata) => {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (!update.messageId || update.content.type !== 'text') {
          break
        }
        const role =
          update.sessionUpdate === 'user_message_chunk'
            ? 'user'
            : update.sessionUpdate === 'agent_thought_chunk'
              ? 'reasoning'
              : 'assistant'
        const recordId =
          role === 'reasoning'
            ? update.messageId.replace(/:reasoning:\d+$/, ':reasoning')
            : update.messageId
        const message = messages.get(recordId) ?? {
          id: recordId,
          role,
          source: 'transcript',
          timestamp:
            typeof metadata.agentTimestampMs === 'number' ? metadata.agentTimestampMs : null,
          blocks: []
        }
        message.blocks.push({
          type: 'text',
          text: update.content.text
        })
        messages.set(message.id, message)
        bytes += Buffer.byteLength(update.content.text)
        while (bytes > MAX_LEGACY_IMPORT_RETAINED_BYTES && messages.size > 0) {
          const [key, oldest] = messages.entries().next().value!
          for (const block of oldest.blocks) {
            if ('text' in block && typeof block.text === 'string') {
              bytes -= Buffer.byteLength(block.text)
            }
          }
          messages.delete(key)
        }
        break
      }
      default:
        break
    }
  })
  return [...messages.values()].map((message) =>
    replacementItem(
      message,
      { provider: 'legacy', agent, sessionId: id, recordId: message.id },
      LEGACY_IMPORT_BLOCK_LIMITS
    )
  )
}
