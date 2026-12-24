import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatHrefRoute } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { toWindowsHostDrivePath } from '../../../../../../shared/file-links/file-uri-path'
import { normalizeWindowsHostMsysCwd } from '../../../../../../shared/file-links/file-link-path-normalization'
import {
  parseExplicitFileLinkTarget,
  resolveExplicitFileLinkTarget,
  resolveExplicitFileLinkTargetPath
} from '../../../../../../shared/file-links/explicit-file-link-target'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { wslMovedPathOnHost } from '../../../../store/repos/wsl-moved-chat-host-workspace'

export type NativeChatResolvedFileLink = {
  absolutePath: string
  line: number | null
  column: number | null
  /** The link names a directory by its trailing separator; the popover can say "Open folder". */
  isDirectoryHint?: true
}

function hasDirectorySeparator(pathText: string): boolean {
  return /[\\/]$/.test(pathText)
}

function resolvePathText(
  pathText: string,
  fallbackLine: number | null,
  fallbackColumn: number | null,
  base: string
): NativeChatResolvedFileLink | null {
  const parsed = parseExplicitFileLinkTarget(pathText, { allowRelativeDirectoryPath: true })
  if (!parsed) {
    return null
  }
  // Explicit agent-authored hrefs bypass automatic terminal-detection filename filters.
  const resolved = resolveExplicitFileLinkTarget(parsed, base)
  if (!resolved) {
    return null
  }
  return {
    absolutePath: resolved.absolutePath,
    line: resolved.line ?? fallbackLine,
    column: resolved.column ?? fallbackColumn,
    ...(hasDirectorySeparator(pathText) ? { isDirectoryHint: true as const } : {})
  }
}

// Same host rule as the terminal check that underlines detected chat paths, so a click opens what was checked.
function routeNativeChatFileHref(
  href: string | undefined,
  base: string,
  worktreePath: string
): NativeChatHrefRoute {
  const route = routeNativeChatHref(href)
  return route.kind === 'file'
    ? { ...route, pathText: toWindowsHostDrivePath(route.pathText, base, worktreePath) }
    : route
}

export function resolveNativeChatFileLink(
  href: string | undefined,
  context: NativeChatFileLinkContext | null
): NativeChatResolvedFileLink | null {
  if (!context) {
    return null
  }
  const base = normalizeWindowsHostMsysCwd(
    context.pathBase ?? context.worktreePath,
    context.worktreePath
  )
  const route = routeNativeChatFileHref(href, base, context.worktreePath)
  if (route.kind !== 'file') {
    return null
  }
  const pathText = context.movedProject
    ? wslMovedPathOnHost(context.movedProject, route.pathText)
    : route.pathText
  if (pathText === null) {
    return null
  }
  if (route.pathKind === 'literal') {
    const absolutePath = resolveExplicitFileLinkTargetPath(pathText, base)
    return absolutePath
      ? {
          absolutePath,
          line: null,
          column: null,
          ...(hasDirectorySeparator(pathText) ? { isDirectoryHint: true as const } : {})
        }
      : null
  }
  return resolvePathText(pathText, route.line, route.column, base)
}
