import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import {
  TERMINAL_OPEN_DOCUMENT_MAX_PATHS,
  terminalOpenDocumentKind,
  type TerminalOpenDocumentKind
} from '../../../../shared/terminal/open-relay/terminal-open-document'

export type TerminalOpenedDocument = { relativePath: string; kind: TerminalOpenDocumentKind }

/**
 * The files a terminal opened that a paired phone may preview: regular files of a kind the phone draws, whose
 * real path (symlinks resolved) stays inside the terminal's worktree, which the phone can already read.
 * Anything else is dropped silently, so a phone never learns of paths outside its workspace.
 */
export async function terminalOpenedDocuments(
  worktreePath: string,
  absolutePaths: readonly string[]
): Promise<TerminalOpenedDocument[]> {
  const root = await realpath(worktreePath).catch(() => null)
  if (root === null) {
    return []
  }
  const documents: TerminalOpenedDocument[] = []
  const seen = new Set<string>()
  for (const candidate of absolutePaths.slice(0, TERMINAL_OPEN_DOCUMENT_MAX_PATHS)) {
    if (!isAbsolute(candidate)) {
      continue
    }
    const real = await realpath(candidate).catch(() => null)
    if (real === null || seen.has(real)) {
      continue
    }
    const relativePath = relative(root, real)
    if (
      relativePath === '' ||
      relativePath === '..' ||
      relativePath.startsWith(`..${sep}`) ||
      isAbsolute(relativePath)
    ) {
      continue
    }
    const kind = terminalOpenDocumentKind(real)
    const stats = kind ? await stat(real).catch(() => null) : null
    if (!kind || !stats?.isFile()) {
      continue
    }
    seen.add(real)
    // The phone's file reads take worktree paths with forward slashes on every platform.
    documents.push({ relativePath: relativePath.split(sep).join('/'), kind })
  }
  return documents
}
