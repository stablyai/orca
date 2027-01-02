import {
  routeNativeChatHrefWithAnchor,
  type NativeChatHrefRoute
} from '#shared/native-chat/file-access/native-chat-href-routing'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import { toWindowsHostDrivePath } from '../../../../../../shared/file-links/file-uri-path'
import { normalizeWindowsHostMsysCwd } from '../../../../../../shared/file-links/file-link-path-normalization'
import {
  parseExplicitFileLinkTarget,
  resolveExplicitFileLinkTarget,
  resolveExplicitFileLinkTargetPath
} from '../../../../../../shared/file-links/explicit-file-link-target'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { isWslMovedChatPathKnown, wslMovedChatPathText } from './wsl-moved-chat-folder'

export type NativeChatResolvedFileLink = {
  absolutePath: string
  line: number | null
  column: number | null
  /** The heading the link names, still percent-encoded; only Markdown files use it. */
  anchor?: string
  /** The link names a directory by its trailing separator; the popover can say "Open folder". */
  isDirectoryHint?: true
  htmlHash?: string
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
  { worktreePath, wslMove }: NativeChatFileLinkContext
): NativeChatHrefRoute {
  const route = routeNativeChatHrefWithAnchor(href)
  if (route.kind !== 'file') {
    return route
  }
  return {
    ...route,
    pathText: wslMove
      ? wslMovedChatPathText(route.pathText, wslMove)
      : toWindowsHostDrivePath(route.pathText, base, worktreePath)
  }
}

export function resolveNativeChatFileLink(
  href: string | undefined,
  context: NativeChatFileLinkContext | null
): NativeChatResolvedFileLink | null {
  const link = resolveInChatFolder(href, context)
  return link && isWslMovedChatPathKnown(link.absolutePath, context?.wslMove) ? link : null
}

function resolveInChatFolder(
  href: string | undefined,
  context: NativeChatFileLinkContext | null
): NativeChatResolvedFileLink | null {
  if (!context || context.wslMove?.isProjectListed === false) {
    return null
  }
  const base = normalizeWindowsHostMsysCwd(
    context.pathBase ?? context.worktreePath,
    context.worktreePath
  )
  const route = routeNativeChatFileHref(href, base, context)
  if (route.kind !== 'file') {
    return null
  }
  if (route.pathKind === 'literal') {
    const absolutePath = resolveExplicitFileLinkTargetPath(route.pathText, base)
    return absolutePath
      ? {
          absolutePath,
          line: null,
          column: null,
          ...(hasDirectorySeparator(route.pathText) ? { isDirectoryHint: true as const } : {})
        }
      : null
  }
  const target = resolvePathText(route.pathText, route.line, route.column, base)
  if (!target || !route.anchor) {
    return target
  }
  if (isHtmlFilePath(target.absolutePath)) {
    // A suffix wins over the fragment in `page.html:10#top`.
    return isHtmlFilePath(route.pathText) ? { ...target, htmlHash: `#${route.anchor}` } : target
  }
  return { ...target, anchor: route.anchor }
}
