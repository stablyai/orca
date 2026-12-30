import { dirname } from 'node:path'
import type { CodexMarkdownReadArgs } from './session-scanner-opencode-sqlite-worker-protocol'

// Only the guest process needs Codex file decoding. Keep it out of native SQLite workers.
export async function readGuestCodexMarkdown({
  filePath,
  sessionsRoot,
  sessionId
}: CodexMarkdownReadArgs) {
  const { readCodexConversationMarkdown } =
    await import('../../../transcripts/codex-conversation-markdown')
  const { readCodexGoneRunRollout } =
    await import('../../../../foreign-sqlite-readers/readers/codex-gone-run-rollout')
  return readCodexConversationMarkdown(filePath, [sessionsRoot], {
    sessionsRoot,
    unindexedThreadId: sessionId,
    read: () =>
      readCodexGoneRunRollout({
        codexHomePath: dirname(sessionsRoot),
        includeArchived: true,
        threadId: sessionId,
        sqliteHomeEnv: process.env.CODEX_SQLITE_HOME ?? null
      })
  })
}
