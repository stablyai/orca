import {
  ANTIGRAVITY_INDEX_MAX_BYTES,
  antigravityCachePath,
  antigravityMetadataWorkspaces,
  antigravitySummariesDbPath,
  readBoundedAntigravityIndex
} from './session-scanner-antigravity-metadata'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  openTranscriptReadStream,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { parseJsonObject } from '../../parsing/session-json-object'
import { timestampMs } from '../../parsing/session-record-time'
import { antigravityHistoryPromptHash } from './antigravity-history-prompt'
import { antigravitySessionOrigin } from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { antigravityAcpSessionMetadataPath } from './session-scanner-antigravity-paths'

const HISTORY_MATCH_WINDOW_MS = 2_000

/** Propagate cancellation and WSL gate errors so scans report failures and rejected reads remain retryable. */
export async function readLocalAntigravityHistory(
  path: string,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    throwIfAiVaultScanCancelled(signal)
    if (!isWslUncPath(path)) {
      const read = await readNodeFileWithinLimit(path, ANTIGRAVITY_INDEX_MAX_BYTES, {
        regularFileOnly: true,
        signal
      })
      return read.buffer.toString('utf8')
    }
    const stats = await wslGatedStat(path, 'scan', signal)
    if (!stats.isFile() || stats.size > ANTIGRAVITY_INDEX_MAX_BYTES) {
      return null
    }
    const input = openTranscriptReadStream(
      path,
      { end: ANTIGRAVITY_INDEX_MAX_BYTES },
      'scan',
      signal
    )
    try {
      return await readBoundedAntigravityIndex(input)
    } finally {
      input.destroy()
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    if (error instanceof WslTranscriptFsError) {
      throw error
    }
    return null
  }
}

type AntigravityHistoryEntry = {
  timestampMs: number
  workspace: string
}

type AntigravityHistoryIndex = {
  byPrompt: Map<string, AntigravityHistoryEntry[]>
  byId: Map<string, string | null>
}

type AntigravityWorkspaceIndex = AntigravityHistoryIndex & {
  workspaceUriPathById: Map<string, string | null>
}

export type AntigravityWorkspaceResolver = {
  enrich(session: AiVaultSession, historyPath: string): Promise<AiVaultSession>
}

export type AntigravitySummaryWorkspaceLookup = (
  dbPath: string,
  sessionId: string,
  alreadyResolved: {
    byId: ReadonlyMap<string, string | null>
    workspaceUriPathById: ReadonlyMap<string, string | null>
  },
  historyPath: string
) => Promise<string | null>

export function createAntigravityWorkspaceResolver(
  readHistory: (historyPath: string) => Promise<string | null>,
  lookupSummaryWorkspace?: AntigravitySummaryWorkspaceLookup
): AntigravityWorkspaceResolver {
  const indexes = new Map<string, Promise<AntigravityWorkspaceIndex>>()

  return {
    async enrich(session, historyPath) {
      if (session.agent !== 'antigravity' || session.cwd) {
        return session
      }
      if (antigravitySessionOrigin(session.filePath) === 'antigravity-acp') {
        // The ACP server records each session's cwd beside it and keeps no history.jsonl.
        const metadata = parseJsonObject(
          (await readHistory(antigravityAcpSessionMetadataPath(historyPath, session.sessionId))) ??
            ''
        )
        const cwd = typeof metadata?.cwd === 'string' ? metadata.cwd.trim() : ''
        return cwd && cwd.length <= 4096 ? { ...session, cwd } : session
      }
      let index = indexes.get(historyPath)
      if (!index) {
        // Evict rejected reads so a transient WSL failure does not poison later enrichment.
        const pending: Promise<AntigravityWorkspaceIndex> = readHistory(historyPath)
          .then(async (history) => {
            const index = indexAntigravityHistory(history)
            const [metadata, projects, lastConversations] = await Promise.all(
              ['conversation_metadata.json', 'projects.json', 'last_conversations.json'].map(
                (name) => readHistory(antigravityCachePath(historyPath, name))
              )
            )
            const { paths, workspaceUriPathById } = antigravityMetadataWorkspaces({
              metadata: metadata ?? null,
              projects: projects ?? null,
              lastConversations: lastConversations ?? null
            })
            for (const [id, path] of paths) {
              if (!index.byId.has(id)) {
                index.byId.set(id, path)
              } else if (index.byId.get(id) !== path) {
                index.byId.set(id, null)
              }
            }
            return { ...index, workspaceUriPathById }
          })
          .catch((error: unknown) => {
            if (indexes.get(historyPath) === pending) {
              indexes.delete(historyPath)
            }
            throw error
          })
        index = pending
        indexes.set(historyPath, pending)
      }
      const resolvedIndex = await index
      const workspace = findAntigravityWorkspace(session, resolvedIndex)
      if (
        workspace !== null ||
        resolvedIndex.byId.has(session.sessionId) ||
        resolvedIndex.workspaceUriPathById.has(session.sessionId) ||
        !lookupSummaryWorkspace
      ) {
        return workspace ? { ...session, cwd: workspace } : session
      }
      try {
        const summaryWorkspace = await lookupSummaryWorkspace(
          antigravitySummariesDbPath(historyPath),
          session.sessionId,
          resolvedIndex,
          historyPath
        )
        return summaryWorkspace ? { ...session, cwd: summaryWorkspace } : session
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
        return session
      }
    }
  }
}

function indexAntigravityHistory(content: string | null): AntigravityHistoryIndex {
  const index: AntigravityHistoryIndex = { byPrompt: new Map(), byId: new Map() }
  if (content && Buffer.byteLength(content) > ANTIGRAVITY_INDEX_MAX_BYTES) {
    return index
  }
  for (const line of content?.split(/\r?\n/).slice(0, 10_000) ?? []) {
    const record = parseJsonObject(line)
    const promptHash = antigravityHistoryPromptHash(record?.display)
    const workspace = typeof record?.workspace === 'string' ? record.workspace.trim() : ''
    const entryTimestampMs = timestampMs(record?.timestamp)
    const id = typeof record?.conversationId === 'string' ? record.conversationId : null
    if (!workspace || workspace.length > 4096 || !Number.isFinite(entryTimestampMs)) {
      continue
    }
    if (id) {
      if (!index.byId.has(id)) {
        index.byId.set(id, workspace)
      } else if (index.byId.get(id) !== workspace) {
        index.byId.set(id, null)
      }
    }
    if (!promptHash) {
      continue
    }
    const entries = index.byPrompt.get(promptHash) ?? []
    entries.push({ timestampMs: entryTimestampMs, workspace })
    index.byPrompt.set(promptHash, entries)
  }
  return index
}

function findAntigravityWorkspace(
  session: AiVaultSession,
  index: AntigravityWorkspaceIndex
): string | null {
  if (index.byId.has(session.sessionId)) {
    return index.byId.get(session.sessionId) ?? null
  }
  // WorkspaceURIs paths are last because they are not canonicalized (/tmp vs /private/tmp).
  return (
    findAntigravityOpeningPromptWorkspace(session, index) ??
    index.workspaceUriPathById.get(session.sessionId) ??
    null
  )
}

function findAntigravityOpeningPromptWorkspace(
  session: AiVaultSession,
  index: AntigravityHistoryIndex
): string | null {
  const opening = session.antigravityOpeningPrompt
  const promptTimestampMs = timestampMs(opening?.timestamp)
  // Titles, createdAt and rolling previews cannot identify the original prompt.
  if (!opening || !Number.isFinite(promptTimestampMs)) {
    return null
  }
  const matches = (index.byPrompt.get(opening.hash) ?? []).filter(
    (entry) => Math.abs(entry.timestampMs - promptTimestampMs) <= HISTORY_MATCH_WINDOW_MS
  )
  // Prompt hash and timestamp proximity identify a workspace only when one history row matches.
  return matches.length === 1 ? (matches[0]?.workspace ?? null) : null
}
