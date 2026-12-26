import { dirname, join, posix, win32 } from 'node:path'
import { formatConversationMarkdown } from '../../../shared/native-chat/transcript/conversation-markdown'
import { physicalLocalCodexGoneRunPath } from '../../codex/structured/threads/codex-gone-run-rollout'
import type { CodexGoneRunRolloutRead } from '../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import {
  codexPhysicalRolloutId,
  verifiedCodexHistorySources
} from '../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readCodexMarkdownTurns } from './codex-markdown-turns'
import { incompleteConversation } from './conversation-markdown-sink'

export function matchesIndexedCodexRollout(
  root: string,
  suffix: string,
  path: string,
  platform = process.platform
) {
  const paths = platform === 'win32' ? win32 : posix
  const actual = paths.relative(root, path).split(paths.sep).join('/')
  if (paths.isAbsolute(actual) || actual === '..' || actual.startsWith('../')) {
    return false
  }
  const admitted = platform === 'win32' ? actual.toLowerCase() : actual
  const indexed = platform === 'win32' ? suffix.toLowerCase() : suffix
  return admitted === indexed || admitted === `${indexed}.zst`
}

export async function readCodexConversationMarkdown(
  filePath: string,
  roots?: readonly string[],
  index?: {
    sessionsRoot: string
    unindexedThreadId?: string
    read: () => Promise<CodexGoneRunRolloutRead>
  }
) {
  const before = await index?.read()
  if (
    before?.status === 'unavailable' ||
    (index?.unindexedThreadId && before?.status === 'unsupported')
  ) {
    return incompleteConversation()
  }
  const sources =
    roots &&
    (await verifiedCodexHistorySources(
      filePath,
      roots,
      before?.status === 'absent' ? index?.unindexedThreadId : undefined
    ))
  let path = sources?.path ?? filePath
  if (index && before?.status === 'found') {
    const id = codexPhysicalRolloutId(before.suffix)
    if (!id || !sources) {
      return incompleteConversation()
    }
    path = await sources.resolve(id)
    // Resolve only the account root. The index suffix is a name to compare, never a path to probe.
    const archived = before.suffix.startsWith('archived_sessions/')
    const root = await physicalLocalCodexGoneRunPath(
      archived ? join(dirname(index.sessionsRoot), 'archived_sessions') : index.sessionsRoot
    )
    const suffix = archived ? before.suffix.slice('archived_sessions/'.length) : before.suffix
    if (!matchesIndexedCodexRollout(root, suffix, path)) {
      return incompleteConversation()
    }
  }
  const turns = await readCodexMarkdownTurns(path, roots, sources && { ...sources, path })
  await sources?.verify()
  const after = await index?.read()
  if (
    after?.status !== before?.status ||
    (after?.status === 'found' && before?.status === 'found' && after.suffix !== before.suffix)
  ) {
    return incompleteConversation()
  }
  return formatConversationMarkdown(turns)
}
