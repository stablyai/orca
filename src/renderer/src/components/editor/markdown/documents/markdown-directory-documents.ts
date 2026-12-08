import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  createMarkdownDocumentListingBudget,
  MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE,
  MarkdownDocumentListingCapacityError,
  retainMarkdownDocument,
  type MarkdownDocumentListingLimits
} from '../../../../../../shared/file-listing/markdown-document-listing-limits'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import { dirname, joinPath } from '@/lib/path'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { hasMarkdownExtension } from '../link-routing/markdown-internal-links'
import { stripMarkdownExtension } from './markdown-doc-links'
import { requestSharedMarkdownDocumentList } from './markdown-document-list-request'

export type ContainingDirectoryInsideRoot = {
  dirPath: string
  dirRelativePath: string
  dirKey: string
}

export type MarkdownDocumentsSnapshot = {
  key: string
  fallbackDirKey: string | null
  documents: MarkdownDocument[]
}

export type WorkspaceCapacityOverflow = {
  scopeKey: string
  startedAt: number
}

export type MarkdownDocumentsListingResult =
  | { kind: 'workspace'; documents: MarkdownDocument[] }
  | {
      kind: 'directory-fallback'
      documents: MarkdownDocument[]
      fallbackDirKey: string
      overflowStartedAt?: number
    }
  | { kind: 'capacity-overflow-empty'; overflowStartedAt?: number }

function normalizeDriveRootDir(dirPath: string, filePath: string): string {
  if (/^[A-Za-z]:$/.test(dirPath)) {
    return `${dirPath}${filePath.includes('\\') ? '\\' : '/'}`
  }
  return dirPath
}

function hasParentSegment(relativePath: string): boolean {
  return relativePath.split('/').includes('..')
}

export function resolveContainingDirectoryInsideRoot(
  worktreePath: string,
  filePath: string
): ContainingDirectoryInsideRoot | null {
  if (!worktreePath || !filePath) {
    return null
  }
  const fileRelativePath = relativePathInsideRoot(worktreePath, filePath)
  if (!fileRelativePath || hasParentSegment(fileRelativePath)) {
    return null
  }
  const dirPath = normalizeDriveRootDir(dirname(filePath), filePath)
  const dirRelativePath = relativePathInsideRoot(worktreePath, dirPath)
  if (dirRelativePath === null || hasParentSegment(dirRelativePath)) {
    return null
  }
  return { dirPath, dirRelativePath, dirKey: normalizeRuntimePathForComparison(dirPath) }
}

export function nextWorkspaceCapacityOverflow(
  current: WorkspaceCapacityOverflow | null,
  scopeKey: string,
  result: MarkdownDocumentsListingResult
): WorkspaceCapacityOverflow | null {
  if (result.kind === 'workspace') {
    return current?.scopeKey === scopeKey ? null : current
  }
  if (result.overflowStartedAt !== undefined) {
    return { scopeKey, startedAt: result.overflowStartedAt }
  }
  return current
}

export function selectActiveMarkdownDocuments(
  snapshot: MarkdownDocumentsSnapshot | null,
  scopeKey: string,
  activeDirKey: string | null
): MarkdownDocument[] {
  if (!snapshot || snapshot.key !== scopeKey) {
    return []
  }
  if (snapshot.fallbackDirKey !== null && snapshot.fallbackDirKey !== activeDirKey) {
    return []
  }
  return snapshot.documents
}

function isSafeEntryName(name: string, windowsPath: boolean): boolean {
  if (!name || name === '.' || name === '..' || name.includes('/')) {
    return false
  }
  return !(windowsPath && name.includes('\\'))
}

export function markdownDocumentsFromDirectoryEntries(
  entries: readonly DirEntry[],
  dirPath: string,
  dirRelativePath: string,
  limits?: Partial<MarkdownDocumentListingLimits>
): MarkdownDocument[] {
  const budget = createMarkdownDocumentListingBudget(limits)
  const windowsPath = isWindowsAbsolutePathLike(dirPath)
  const documents: MarkdownDocument[] = []

  for (const entry of entries) {
    if (
      entry.isDirectory ||
      !isSafeEntryName(entry.name, windowsPath) ||
      !hasMarkdownExtension(entry.name)
    ) {
      continue
    }
    const relativePath = dirRelativePath ? `${dirRelativePath}/${entry.name}` : entry.name
    const document: MarkdownDocument = {
      filePath: joinPath(dirPath, entry.name),
      relativePath,
      basename: entry.name,
      name: stripMarkdownExtension(entry.name)
    }
    try {
      retainMarkdownDocument(budget, document)
    } catch (error) {
      if (error instanceof MarkdownDocumentListingCapacityError) {
        break
      }
      throw error
    }
    documents.push(document)
  }

  return documents.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}

async function listContainingDirectoryFallback(
  context: RuntimeFileOperationArgs,
  activeDirectory: ContainingDirectoryInsideRoot | null,
  overflowStartedAt?: number
): Promise<MarkdownDocumentsListingResult> {
  if (!activeDirectory) {
    return { kind: 'capacity-overflow-empty', overflowStartedAt }
  }
  try {
    const entries = await readRuntimeDirectory(context, activeDirectory.dirPath)
    return {
      kind: 'directory-fallback',
      documents: markdownDocumentsFromDirectoryEntries(
        entries,
        activeDirectory.dirPath,
        activeDirectory.dirRelativePath
      ),
      fallbackDirKey: activeDirectory.dirKey,
      overflowStartedAt
    }
  } catch {
    return { kind: 'capacity-overflow-empty', overflowStartedAt }
  }
}

export async function loadMarkdownDocumentsWithFallback({
  context,
  worktreePath,
  scopeKey,
  activeDirectory,
  requireFresh,
  freshAfter,
  cachedOverflow
}: {
  context: RuntimeFileOperationArgs
  worktreePath: string
  scopeKey: string
  activeDirectory: ContainingDirectoryInsideRoot | null
  requireFresh: boolean
  freshAfter?: number
  cachedOverflow: WorkspaceCapacityOverflow | null
}): Promise<MarkdownDocumentsListingResult> {
  const skipWorkspaceListing =
    !requireFresh &&
    cachedOverflow?.scopeKey === scopeKey &&
    (freshAfter === undefined || freshAfter <= cachedOverflow.startedAt)
  if (skipWorkspaceListing) {
    return listContainingDirectoryFallback(context, activeDirectory)
  }

  const scanStartedAt = performance.now()
  try {
    const documents = await requestSharedMarkdownDocumentList(context, worktreePath, {
      requireFresh,
      ...(freshAfter === undefined ? {} : { freshAfter })
    })
    return { kind: 'workspace', documents }
  } catch (error) {
    if (readIpcErrorDetail(error) !== MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE) {
      throw error
    }
    return listContainingDirectoryFallback(context, activeDirectory, scanStartedAt)
  }
}
