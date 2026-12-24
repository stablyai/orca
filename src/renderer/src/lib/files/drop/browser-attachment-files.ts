import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

// Browser Files lack paths; use claim tokens ending in the filename so path-based chips still display basename correctly.
const TOKEN_PREFIX = 'orca-browser-file:'

const heldFiles = new Map<string, File>()
const heldFolders = new Map<string, BrowserFolder>()
const directoryFiles = new WeakSet<File>()

/** A dropped folder walked in pre-order, so each directory precedes what it contains; `error` defers a walk failure to staging. */
export type BrowserFolder = {
  name: string
  entries: (
    | { relativePath: string; kind: 'directory' }
    | { relativePath: string; kind: 'file'; file: File }
  )[]
  files: Map<string, File>
  error?: string
}

export function holdBrowserAttachmentFiles(files: readonly File[]): string[] {
  return files.map((file) => {
    const token = `${TOKEN_PREFIX}${createNonSecureContextUuid()}/${file.name}`
    heldFiles.set(token, file)
    return token
  })
}

export function holdBrowserFolder(folder: BrowserFolder): string {
  const token = `${TOKEN_PREFIX}${createNonSecureContextUuid()}/${folder.name}`
  heldFolders.set(token, folder)
  return token
}

export function readBrowserFolder(token: string): BrowserFolder | null {
  return heldFolders.get(token) ?? null
}

export function isBrowserAttachmentFileToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX)
}

export function readBrowserAttachmentFile(token: string): File | null {
  return heldFiles.get(token) ?? null
}

/** Releases whatever an attach left unclaimed (refused, abandoned, failed); other paths are ignored. */
export function releaseBrowserAttachmentFiles(paths: readonly string[]): void {
  for (const path of paths) {
    heldFiles.delete(path)
    heldFolders.delete(path)
  }
}

/** Browsers hand a dropped folder over as an empty File; only the drop event's entries tell them apart. */
export function filesFromBrowserDrop(dataTransfer: DataTransfer | null): File[] {
  const files: File[] = []
  for (const item of Array.from(dataTransfer?.items ?? [])) {
    const file = item.kind === 'file' ? item.getAsFile() : null
    if (!file) {
      continue
    }
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      directoryFiles.add(file)
    }
    files.push(file)
  }
  return files
}

export function isBrowserDirectoryFile(file: File): boolean {
  return directoryFiles.has(file)
}
