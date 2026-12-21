import type { AiVaultConversationMarkdownArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { splitOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { findLocalHistorySession } from '../listing/cached-session-list'
import { isConfirmedWslHistoryRow } from '../listing/ai-vault-wsl-session-carryover'
import { AI_VAULT_AGENT_SOURCES } from '../discovery/session-scanner-agent-sources'
import { localAiVaultScanRoots } from '../discovery/ai-vault-scan-roots'
import { readSessionConversationMarkdown } from './session-conversation-markdown'
import { wakeNativeChatTranscriptDistro } from '../../native-chat/transcript-discovery/native-chat-open-wake'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { readCodexGoneRunRolloutFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  codexHistorySources,
  codexPhysicalRolloutId
} from '../../native-chat/transcript-history/codex/codex-rollout-history-source'

export async function exportHistoryConversationMarkdown(
  source: Omit<AiVaultConversationMarkdownArgs, 'executionHostId'>
): Promise<string> {
  const distro = wslDistroForPath(source.filePath)
  const wakeBeforeScan = distro && isConfirmedWslHistoryRow(source)
  if (wakeBeforeScan) {
    await wakeNativeChatTranscriptDistro(distro)
  }
  const row = await findLocalHistorySession(source, Boolean(wakeBeforeScan))
  if (!row || splitOrcaJournalSessionPath(row.filePath)) {
    throw new Error('The provider transcript is unavailable.')
  }
  if (!wakeBeforeScan) {
    await wakeNativeChatTranscriptDistro(wslDistroForPath(row.filePath))
  }
  if (row.agent === 'codex') {
    const options = await localAiVaultScanRoots()
    const roots = AI_VAULT_AGENT_SOURCES.codex?.rootDirs(options, options.wslHomeDirs)
    if (!roots?.length) {
      throw new Error('The Codex session store is unavailable.')
    }
    let filePath = row.filePath
    if (row.codexHome && !wslDistroForPath(filePath)) {
      const index = await readCodexGoneRunRolloutFromWorker(
        row.codexHome,
        process.env.CODEX_SQLITE_HOME ?? null,
        row.sessionId
      )
      if (index.status === 'unavailable') {
        throw new Error('The current Codex rollout is unavailable.')
      }
      if (index.status === 'found') {
        const id = codexPhysicalRolloutId(index.suffix)
        if (!id) {
          throw new Error('Invalid Codex rollout in the thread index.')
        }
        if (id !== codexPhysicalRolloutId(filePath)) {
          filePath = await (await codexHistorySources(filePath, roots)).resolve(id)
        }
      }
    }
    return readSessionConversationMarkdown({ ...row, filePath }, roots)
  }
  return readSessionConversationMarkdown(row)
}
