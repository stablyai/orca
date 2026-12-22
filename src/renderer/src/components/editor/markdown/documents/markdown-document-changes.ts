import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  assertMarkdownDocumentsWithinLimit,
  MarkdownDocumentListingCapacityError
} from '../../../../../../shared/file-listing/markdown-document-listing-limits'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { hasMarkdownExtension } from '../link-routing/markdown-internal-links'
import { getMarkdownDocumentRelativePaths } from './markdown-document-list-request'

function included(path: string, directory: boolean, excluded: readonly string[]): boolean {
  const parts = path.split('/')
  if (!directory) {
    parts.pop()
  }
  return !parts.some(
    (name) =>
      name === 'node_modules' ||
      (name.startsWith('.') && name !== '.github') ||
      excluded.includes(name)
  )
}

// null means the batch cannot prove exact membership. Never publish a partial update.
export function applyMarkdownChanges(
  documents: MarkdownDocument[],
  root: string,
  events: readonly FsChangeEvent[],
  excluded: readonly string[]
): MarkdownDocument[] | null {
  const paths = getMarkdownDocumentRelativePaths(documents)
  let next: Map<string, MarkdownDocument> | undefined
  function edit(): Map<string, MarkdownDocument> {
    return (next ??= new Map(documents.map((doc) => [doc.relativePath, doc])))
  }
  for (const event of events) {
    if (event.kind === 'overflow') {
      return null
    }
    if (event.kind === 'update') {
      continue
    }
    const path = relativePathInsideRoot(root, event.absolutePath)
    const old = event.oldAbsolutePath && relativePathInsideRoot(root, event.oldAbsolutePath)
    if (event.kind === 'rename' && !event.oldAbsolutePath) {
      return null
    }
    for (const removed of [old, event.kind === 'delete' ? path : null]) {
      if (!removed) {
        continue
      }
      if (next ? next.has(removed) : paths.has(removed)) {
        edit().delete(removed)
      }
      if (
        event.isDirectory === true ||
        (event.isDirectory === undefined && paths.has(`${removed}/`))
      ) {
        const prefix = `${removed}/`
        for (const key of next?.keys() ?? paths) {
          if (key.startsWith(prefix)) {
            edit().delete(key)
          }
        }
      }
    }
    if (!path || event.kind === 'delete') {
      continue
    }
    if (path.split('/').some((part) => part === '..' || part === '.')) {
      return null
    }
    if (!included(path, !!event.isDirectory, excluded)) {
      continue
    }
    if (event.isDirectory) {
      return null
    }
    if (!hasMarkdownExtension(path) || (next ? next.has(path) : paths.has(path))) {
      continue
    }
    if (event.isDirectory === undefined) {
      return null
    }
    const basename = path.slice(path.lastIndexOf('/') + 1)
    const dot = basename.lastIndexOf('.')
    if (dot <= 0) {
      continue
    }
    edit().set(path, {
      filePath: event.absolutePath,
      relativePath: path,
      basename,
      name: basename.slice(0, dot)
    })
  }
  if (!next) {
    return documents
  }
  const result = Array.from(next.values())
  try {
    assertMarkdownDocumentsWithinLimit(result)
  } catch (error) {
    if (error instanceof MarkdownDocumentListingCapacityError) {
      return null
    }
    throw error
  }
  return result.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}
