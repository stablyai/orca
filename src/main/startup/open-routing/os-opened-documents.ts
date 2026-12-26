import { stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FileDocument } from '../../../shared/file-listing/file-document'
import { ensureDefaultFloatingWorkspacePath } from '../../workspaces/paths/floating-workspace-directory'
import {
  fileDocumentFromFilePath,
  isMarkdownDocumentName
} from '../../../shared/file-listing/markdown-document-paths'

export function isOsOpenedDocumentName(name: string): boolean {
  const extension = path.extname(name).toLowerCase()
  return isMarkdownDocumentName(name) || extension === '.csv' || extension === '.tsv'
}

// Bound runaway argv so paths cannot occupy memory for the entire session.
export const MAX_PENDING_OS_OPENED_DOCUMENTS = 32

/** Accept file URLs defensively because Linux %U permits URLs, though GLib currently decodes local ones before spawn. macOS/Windows provide paths. */
function localPathFromArgument(argument: string, platform: NodeJS.Platform): string | null {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (argument.startsWith('file://')) {
    try {
      // Explicit target-platform decoding keeps host-independent behavior and restores Windows UNC paths.
      return fileURLToPath(argument, { windows: platform === 'win32' })
    } catch {
      return null
    }
  }
  return pathApi.isAbsolute(argument) ? argument : null
}

/** Parse, normalize, and deduplicate absolute/file-URL local arguments without extension filtering. */
function candidateLocalPathsFromArguments(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const seen = new Set<string>()
  const paths: string[] = []
  for (const rawArgument of argv) {
    if (!rawArgument || rawArgument.startsWith('-')) {
      continue
    }
    const argument = localPathFromArgument(rawArgument, platform)
    if (!argument) {
      continue
    }
    const normalized = pathApi.normalize(argument)
    // Windows drive/8.3 casing can change across shell round trips; dedupe case-insensitively.
    const key = platform === 'win32' ? normalized.toLowerCase() : normalized
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    paths.push(normalized)
  }
  return paths
}

/** Accept absolute supported documents; entrypoints fail extension checks and relative paths have no meaningful second-instance cwd. */
export function documentPathsFromArguments(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform,
  isSupported: (filePath: string) => boolean = isOsOpenedDocumentName
): string[] {
  return candidateLocalPathsFromArguments(argv, platform).filter(isSupported)
}

function appendBoundedPaths(
  current: readonly string[],
  incoming: readonly string[],
  platform: NodeJS.Platform
): { paths: string[]; admittedCount: number } {
  const keyOf = (filePath: string) => (platform === 'win32' ? filePath.toLowerCase() : filePath)
  const merged = [...current]
  const seen = new Set(merged.map(keyOf))
  let admittedCount = 0
  let droppedCount = 0
  for (const filePath of incoming) {
    const key = keyOf(filePath)
    if (seen.has(key)) {
      admittedCount += 1
      continue
    }
    if (merged.length >= MAX_PENDING_OS_OPENED_DOCUMENTS) {
      droppedCount += 1
      continue
    }
    seen.add(key)
    merged.push(filePath)
    admittedCount += 1
  }
  if (droppedCount > 0) {
    // Report dropped selections; explicitly requested files must not disappear without evidence.
    console.warn(
      `[os-open] Dropped ${droppedCount} of ${incoming.length} OS-opened documents; the pending queue is capped at ${MAX_PENDING_OS_OPENED_DOCUMENTS}.`
    )
  }
  return { paths: merged.slice(0, MAX_PENDING_OS_OPENED_DOCUMENTS), admittedCount }
}

/** Share separate push/pull buffers so plugin waits or overflow never delay or evict built-in documents. */
export class OsOpenedDocumentState {
  private pending: string[] = []
  private pendingPlugin: string[] = []

  /** True means at least one supported (or pending plugin-check) document was admitted or already queued. */
  capture(
    argv: readonly string[],
    publish?: () => void,
    isSupported?: (filePath: string) => boolean | 'pending'
  ): boolean {
    return this.captureSelected(argv, publish, isSupported)
  }

  /** True means at least one supported (or pending plugin-check) document was admitted or already queued. */
  captureFilePaths(
    filePaths: readonly string[],
    publish?: () => void,
    isSupported?: (filePath: string) => boolean | 'pending'
  ): boolean {
    return this.captureSelected(filePaths, publish, isSupported)
  }

  private captureSelected(
    argv: readonly string[],
    publish?: () => void,
    isSupported?: (filePath: string) => boolean | 'pending'
  ): boolean {
    const builtIn: string[] = []
    const plugin: string[] = []
    for (const filePath of candidateLocalPathsFromArguments(argv, process.platform)) {
      if (isOsOpenedDocumentName(filePath)) {
        builtIn.push(filePath)
        continue
      }
      const verdict = isSupported?.(filePath)
      if (verdict === true || verdict === 'pending') {
        plugin.push(filePath)
      }
    }
    if (builtIn.length === 0 && plugin.length === 0) {
      return false
    }
    const builtInResult = appendBoundedPaths(this.pending, builtIn, process.platform)
    const pluginResult = appendBoundedPaths(this.pendingPlugin, plugin, process.platform)
    this.pending = builtInResult.paths
    this.pendingPlugin = pluginResult.paths
    if (builtInResult.admittedCount === 0 && pluginResult.admittedCount === 0) {
      return false
    }
    publish?.()
    return true
  }

  consumeBuiltIn(): string[] {
    const builtIn = this.pending
    this.pending = []
    return builtIn
  }

  consumePluginCandidates(): string[] {
    const plugin = this.pendingPlugin
    this.pendingPlugin = []
    return plugin
  }

  consume(): string[] {
    return [...this.consumeBuiltIn(), ...this.consumePluginCandidates()]
  }

  /** Puts an undelivered batch back at the front so the next renderer still receives it. */
  restore(filePaths: readonly string[]): void {
    const builtIn = filePaths.filter(isOsOpenedDocumentName)
    const plugin = filePaths.filter((filePath) => !isOsOpenedDocumentName(filePath))
    this.pending = appendBoundedPaths(builtIn, this.pending, process.platform).paths
    this.pendingPlugin = appendBoundedPaths(plugin, this.pendingPlugin, process.platform).paths
  }
}

/** Use the floating workspace file-picker shape so OS-opened files retain explicit user-file access. */
export async function resolveOsOpenedDocuments(
  filePaths: readonly string[],
  options?: {
    resolveCustomEditorSupport?: () => Promise<(filePath: string) => boolean>
  }
): Promise<FileDocument[]> {
  const candidates = candidateLocalPathsFromArguments(filePaths)
  if (candidates.length === 0) {
    return []
  }
  let isPluginSupported: (filePath: string) => boolean = () => false
  if (
    candidates.some((filePath) => !isOsOpenedDocumentName(filePath)) &&
    options?.resolveCustomEditorSupport
  ) {
    try {
      isPluginSupported = await options.resolveCustomEditorSupport()
    } catch {
      isPluginSupported = () => false
    }
  }
  const supportedPaths = candidates
    .filter((filePath) => isOsOpenedDocumentName(filePath) || isPluginSupported(filePath))
    .slice(0, MAX_PENDING_OS_OPENED_DOCUMENTS)
  if (supportedPaths.length === 0) {
    return []
  }
  const floatingRoot = await ensureDefaultFloatingWorkspacePath()
  const documents: FileDocument[] = []
  for (const filePath of supportedPaths) {
    try {
      // Shell paths can name directories or files deleted before resolution; only open actual files.
      if (!(await stat(filePath)).isFile()) {
        continue
      }
    } catch {
      continue
    }
    documents.push(
      fileDocumentFromFilePath(floatingRoot, filePath, {
        outsideRootRelativePath: 'basename'
      })
    )
  }
  return documents
}
