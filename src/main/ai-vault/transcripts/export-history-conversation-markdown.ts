import type { AiVaultConversationMarkdownArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { splitOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import {
  aiVaultSessionListCacheGeneration,
  findLocalHistorySession
} from '../listing/cached-session-list'
import { isConfirmedWslHistoryRow } from '../listing/ai-vault-wsl-session-carryover'
import {
  AI_VAULT_AGENT_SOURCES,
  DEFAULT_CODEX_HOME_DIR
} from '../discovery/session-scanner-agent-sources'
import { localAiVaultScanRoots } from '../discovery/ai-vault-scan-roots'
import { readSessionConversationMarkdown } from './session-conversation-markdown'
import { wakeNativeChatTranscriptDistro } from '../../native-chat/transcript-discovery/native-chat-open-wake'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { readCodexGoneRunRolloutFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { join, posix } from 'node:path'
import { wslUncPathToLinux } from '../../../shared/file-access/wsl-paths'
import { readCodexConversationMarkdown } from './codex-conversation-markdown'
import { waitForOpenCodeWslReader } from '../scanners/opencode/reader-transport/opencode-wsl-runtime-preparation'
import {
  mergeOpenCodeWslReaders,
  openCodeWslClient
} from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { incompleteConversation } from './conversation-markdown-sink'

export async function exportHistoryConversationMarkdown(
  source: Omit<AiVaultConversationMarkdownArgs, 'executionHostId'>,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  const generation = aiVaultSessionListCacheGeneration()
  const distro = wslDistroForPath(source.filePath)
  const wakeBeforeScan = distro && isConfirmedWslHistoryRow(source)
  if (wakeBeforeScan) {
    await wakeNativeChatTranscriptDistro(distro, signal)
    signal?.throwIfAborted()
  }
  const row = await findLocalHistorySession(source, Boolean(wakeBeforeScan))
  signal?.throwIfAborted()
  if (generation !== aiVaultSessionListCacheGeneration()) {
    return incompleteConversation()
  }
  if (!row || splitOrcaJournalSessionPath(row.filePath)) {
    throw new Error('The provider transcript is unavailable.')
  }
  if (!wakeBeforeScan) {
    await wakeNativeChatTranscriptDistro(wslDistroForPath(row.filePath), signal)
    signal?.throwIfAborted()
  }
  if (row.agent === 'codex') {
    const options = await localAiVaultScanRoots()
    signal?.throwIfAborted()
    const roots = AI_VAULT_AGENT_SOURCES.codex?.rootDirs(options, options.wslHomeDirs)
    if (!roots?.length) {
      throw new Error('The Codex session store is unavailable.')
    }
    const home = row.codexHome
    const owner = wslDistroForPath(row.filePath)
    if (owner) {
      const filePath = wslUncPathToLinux(row.filePath, owner)!
      const guestHome = home && wslUncPathToLinux(home, owner)
      const matches = roots
        .map((root) => wslUncPathToLinux(root, owner))
        .filter(
          (root) =>
            root &&
            posix.basename(root) === 'sessions' &&
            (!home || posix.dirname(root) === guestHome) &&
            [root, posix.join(posix.dirname(root), 'archived_sessions')].some((store) =>
              filePath.startsWith(`${store}/`)
            )
        )
      const [sessionsRoot] = matches
      if (matches.length !== 1 || !sessionsRoot || filePath !== posix.normalize(filePath)) {
        return incompleteConversation()
      }
      // The guest reader uses Linux account containment and the guest's own thread index.
      mergeOpenCodeWslReaders([await waitForOpenCodeWslReader(owner, filePath, signal)])
      const client = await openCodeWslClient(owner, row.filePath, signal)
      return client.conversationMarkdown(
        {
          kind: 'codex-conversation-markdown',
          sessionsRoot,
          filePath,
          sessionId: row.sessionId
        },
        signal
      )
    }
    // The scanner stores null for the default account, whose index is still authoritative.
    const localHome = home ?? DEFAULT_CODEX_HOME_DIR
    const sessionsRoot = join(localHome, 'sessions')
    if (!roots.includes(sessionsRoot)) {
      return incompleteConversation()
    }
    return readCodexConversationMarkdown(row.filePath, [sessionsRoot], {
      sessionsRoot,
      unindexedThreadId: row.sessionId,
      read: () =>
        readCodexGoneRunRolloutFromWorker(
          localHome,
          process.env.CODEX_SQLITE_HOME ?? null,
          row.sessionId,
          { includeArchived: true }
        )
    })
  }
  return readSessionConversationMarkdown(row)
}
