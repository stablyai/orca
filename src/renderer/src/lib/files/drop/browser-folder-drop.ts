import type { PreparedDroppedPaths } from '../../../../../shared/file-import/native-file-drop-preparation'
import {
  holdBrowserAttachmentFiles,
  holdBrowserFolder,
  type BrowserFolder
} from './browser-attachment-files'

// Bound a dropped tree before any of it is staged, so an accidental home-folder drop fails fast.
export const BROWSER_FOLDER_MAX_ENTRIES = 10_000
export const BROWSER_FOLDER_MAX_DEPTH = 32

type DroppedItem = { file: File | null; entry: FileSystemEntry | null }

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject))
}

function readFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile
}

async function walkFolder(root: FileSystemDirectoryEntry): Promise<BrowserFolder> {
  const folder: BrowserFolder = { name: root.name, entries: [], files: new Map() }
  const visit = async (dir: FileSystemDirectoryEntry, prefix: string, depth: number) => {
    if (depth > BROWSER_FOLDER_MAX_DEPTH) {
      throw new Error(`'${root.name}' is nested deeper than ${BROWSER_FOLDER_MAX_DEPTH} folders`)
    }
    const reader = dir.createReader()
    // readEntries returns at most ~100 entries per call; an empty batch marks the end.
    for (let batch = await readBatch(reader); batch.length > 0; batch = await readBatch(reader)) {
      for (const entry of batch) {
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.name.includes('\\')) {
          throw new Error(`'${relativePath}' has a backslash in its name`)
        }
        if (folder.entries.length >= BROWSER_FOLDER_MAX_ENTRIES) {
          throw new Error(`'${root.name}' has more than ${BROWSER_FOLDER_MAX_ENTRIES} entries`)
        }
        if (isDirectoryEntry(entry)) {
          folder.entries.push({ relativePath, kind: 'directory' })
          await visit(entry, relativePath, depth + 1)
        } else if (isFileEntry(entry)) {
          const file = await readFile(entry)
          folder.entries.push({ relativePath, kind: 'file', file })
          folder.files.set(relativePath, file)
        }
      }
    }
  }
  try {
    if (root.name.includes('\\')) {
      throw new Error(`'${root.name}' has a backslash in its name`)
    }
    await visit(root, '', 1)
  } catch (error) {
    // Entries API errors may carry only a DOMException name, and an empty reason would read as success.
    folder.error = (error instanceof Error && error.message) || `Could not read '${root.name}'`
  }
  return folder
}

/**
 * Holds a browser drop's files and walks its folders into held trees. Entries are only readable
 * during the drop event, so they are captured before the first await.
 */
export function holdBrowserDrop(dataTransfer: DataTransfer | null): Promise<PreparedDroppedPaths> {
  const items: DroppedItem[] = Array.from(dataTransfer?.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => ({ file: item.getAsFile(), entry: item.webkitGetAsEntry?.() ?? null }))
  return Promise.all(
    items.map(async ({ file, entry }) => {
      if (entry && isDirectoryEntry(entry)) {
        return holdBrowserFolder(await walkFolder(entry))
      }
      return file ? holdBrowserAttachmentFiles([file])[0] : null
    })
  ).then((paths) => ({
    paths: paths.filter((path): path is string => path !== null),
    failures: []
  }))
}
