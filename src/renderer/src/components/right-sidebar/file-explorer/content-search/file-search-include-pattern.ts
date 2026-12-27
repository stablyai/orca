import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'

const SEARCH_GLOB_LITERAL_META = new Set(['\\', '*', '?', '[', ']', '{', '}', '!', ','])

function escapeSearchGlobLiteralSegment(segment: string): string {
  let escaped = ''
  for (const ch of segment) {
    escaped += SEARCH_GLOB_LITERAL_META.has(ch) ? `\\${ch}` : ch
  }
  return escaped
}

/** Append /** so 'Find in folder' stays anchored to this one folder, not every same-named folder at any depth. */
export function folderRelativePathToIncludeGlob(relativePath: string, rootPath: string): string {
  const normalized = normalizeRelativePath(relativePath, rootPath).replace(/\/+$/, '')
  if (!normalized) {
    return ''
  }
  const escaped = normalized.split('/').map(escapeSearchGlobLiteralSegment).join('/')
  // Escape leading whitespace so pattern-list trimming keeps it; ripgrep drops non-ASCII [ ] classes.
  return `${escaped.replace(/^\s/, '\\$&')}/**`
}

export function selectedExplorerFolderIncludeGlob(activeElement: Element | null): string | null {
  const explorerShell = activeElement?.closest('[data-orca-explorer-shell]')
  // Why: Host mode hides the project tree, so its selection must not scope a search the user cannot see.
  // An empty glob still claims the shortcut, which the Host filter field would otherwise keep.
  if (explorerShell?.querySelector('[data-file-explorer-host-overlay]')) {
    return ''
  }
  return explorerShell?.getAttribute('data-selected-folder-include-glob') ?? null
}
