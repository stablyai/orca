import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike
} from '#shared/file-access/cross-platform-path'
import { workspaceRouteParams } from '../../navigation/workspace-execution-host'
import { translate } from '../../i18n/mobile-i18n'
import {
  markdownLinkPathResolve,
  type MobileFilePreviewRpcSender
} from '../preview/mobile-file-preview-operations'
import {
  createMobileFilePreviewHref,
  displayNameFromPreviewPath,
  type MobileFilePreviewHref,
  type MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'

const TIMEOUT_PATTERN = /timed?\s*out|\bETIMEDOUT\b/i
const RAW_TRANSPORT_DETAIL_PATTERN =
  /\n|\bat \S+ \(|\(node:|\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+\b/
const UNC_PATH_PATTERN = /^(\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/
const WINDOWS_DRIVE_PATTERN = /^([A-Za-z]:)([\\/])(.*)$/
const WINDOWS_DRIVE_RELATIVE_PATTERN = /^[A-Za-z]:(?![\\/])/
const HOST_SPECIAL_PREFIX_PATTERN = /^(?:~(?:\/|$)|[A-Za-z]:)/

type MobileMarkdownHostPathTarget = {
  path: string
  line: number | null
  column: number | null
  anchor?: string
  /** Read a plain link such as `/docs/a.md` in a workspace document from the repository root, as
   *  GitHub does. */
  rootRelative?: boolean
}

type MobileMarkdownHostPathRequest = {
  requestPath: string
  cwd?: string
  line: number | null
  column: number | null
}

type MobileMarkdownHostFileLinkFailure = {
  ok: false
  kind: 'invalid' | 'directory' | 'not-found' | 'timeout' | 'error'
  message: string
}

type MobileMarkdownHostFileLinkResult =
  | { ok: true; href: MobileFilePreviewHref }
  | MobileMarkdownHostFileLinkFailure

function openFailed(path: string): MobileMarkdownHostFileLinkFailure {
  return {
    ok: false,
    kind: 'error',
    message: path
      ? translate('files.markdownFileLink.openFailed', "Couldn't open {{path}}", { path })
      : translate('files.filePreviewScreen.openFailed', 'Unable to open file')
  }
}

/** Parent directory of a POSIX, Windows drive, or UNC absolute path, preserving its host separator style. */
export function parentDirectoryOfAbsolutePath(absolutePath: string): string | null {
  const uncMatch = UNC_PATH_PATTERN.exec(absolutePath)
  if (uncMatch) {
    const [, prefix, host, share, rest = ''] = uncMatch
    const sep = prefix === '\\\\' ? '\\' : '/'
    const trimmedRest = rest.replace(/[\\/]+$/, '')
    const lastSep = Math.max(trimmedRest.lastIndexOf('/'), trimmedRest.lastIndexOf('\\'))
    return lastSep <= 0
      ? `${prefix}${host}${sep}${share}`
      : `${prefix}${host}${sep}${share}${sep}${trimmedRest.slice(0, lastSep)}`
  }

  const driveMatch = WINDOWS_DRIVE_PATTERN.exec(absolutePath)
  if (driveMatch) {
    const [, drive, sep, rest] = driveMatch
    const trimmedRest = rest.replace(/[\\/]+$/, '')
    const lastSep = Math.max(trimmedRest.lastIndexOf('/'), trimmedRest.lastIndexOf('\\'))
    return lastSep <= 0 ? `${drive}${sep}` : `${drive}${sep}${trimmedRest.slice(0, lastSep)}`
  }

  if (absolutePath.startsWith('/')) {
    const trimmed = absolutePath.replace(/\/+$/, '')
    const lastSlash = trimmed.lastIndexOf('/')
    return lastSlash <= 0 ? '/' : trimmed.slice(0, lastSlash)
  }

  return null
}

/** Express a document-relative link target relative to the workspace root so the host resolves `../` from the document's folder. */
function relativePathFromWorktreeRoot(
  documentRelativePath: string,
  targetRelativePath: string
): string | null {
  const stack = documentRelativePath
    .replaceAll('\\', '/')
    .split('/')
    .slice(0, -1)
    .filter((segment) => segment.length > 0 && segment !== '.')
  let leadingParents = 0

  for (const segment of targetRelativePath.replaceAll('\\', '/').split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (stack.length > 0) {
        stack.pop()
      } else {
        leadingParents += 1
      }
      continue
    }
    stack.push(segment)
  }

  const parts = [...Array.from({ length: leadingParents }, () => '..'), ...stack]
  if (parts.length === 0) {
    return null
  }
  const normalized = parts.join('/')
  // Keep `./` when normalization would expose `~/` or drive syntax the host resolver expands outside the workspace.
  return HOST_SPECIAL_PREFIX_PATTERN.test(normalized) ? `./${normalized}` : normalized
}

export function buildMobileMarkdownHostPathRequest(
  params: Pick<MobileFilePreviewRouteParams, 'source' | 'relativePath' | 'absolutePath'>,
  target: MobileMarkdownHostPathTarget
): MobileMarkdownHostPathRequest | null {
  const { path, line, column } = target
  if (!path || path.includes('\0')) {
    return null
  }
  // `/../` leaves the repository.
  if (target.rootRelative) {
    const rooted = relativePathFromWorktreeRoot('', path)
    return rooted && !/^\.\.(?:\/|$)/.test(rooted) ? { requestPath: rooted, line, column } : null
  }
  if (isRuntimePathAbsolute(path) || isWindowsAbsolutePathLike(path) || /^~[\\/]/.test(path)) {
    return { requestPath: path, line, column }
  }
  if (params.source === 'terminalArtifact' && params.absolutePath) {
    const cwd = parentDirectoryOfAbsolutePath(params.absolutePath)
    return cwd ? { requestPath: path, cwd, line, column } : null
  }
  if (params.relativePath) {
    const requestPath = relativePathFromWorktreeRoot(params.relativePath, path)
    return requestPath ? { requestPath, line, column } : null
  }
  // Chat attachments and worktree-rooted links (bot item comments) resolve against the workspace root.
  if (params.source === 'chatAttachment' || params.source === 'worktree') {
    if (WINDOWS_DRIVE_RELATIVE_PATTERN.test(path)) {
      return null
    }
    const requestPath = relativePathFromWorktreeRoot('', path)
    return requestPath ? { requestPath, line, column } : null
  }
  return null
}

function hostReportedFailure(message: unknown, path: string): MobileMarkdownHostFileLinkFailure {
  const trimmed = typeof message === 'string' ? message.trim() : ''
  return trimmed && !RAW_TRANSPORT_DETAIL_PATTERN.test(trimmed) && trimmed.length <= 160
    ? { ok: false, kind: 'error', message: trimmed }
    : openFailed(path)
}

function transportFailure(error: unknown, path: string): MobileMarkdownHostFileLinkFailure {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (!TIMEOUT_PATTERN.test(raw)) {
    return hostReportedFailure(raw, path)
  }
  return {
    ok: false,
    kind: 'timeout',
    message: translate('files.markdownFileLink.timedOut', 'Timed out opening {{path}}', { path })
  }
}

/** Resolve a Markdown file link on the file-owning execution host and return an in-app preview href. */
export async function resolveMobileMarkdownHostFileLink(
  client: MobileFilePreviewRpcSender,
  params: MobileFilePreviewRouteParams,
  target: MobileMarkdownHostPathTarget
): Promise<MobileMarkdownHostFileLinkResult> {
  const request = buildMobileMarkdownHostPathRequest(params, target)
  if (!request) {
    return { ...openFailed(target.path), kind: 'invalid' }
  }
  if (params.confined === '1') {
    return {
      ok: false,
      kind: 'invalid',
      message: translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", {
        path: request.requestPath
      })
    }
  }

  let response: Awaited<ReturnType<typeof markdownLinkPathResolve.request>>
  try {
    response = await markdownLinkPathResolve.request(
      client,
      {
        worktree: `id:${params.worktreeId}`,
        pathText: request.requestPath,
        crossWorkspace: true,
        forSave: false,
        ...(request.cwd ? { cwd: request.cwd } : {})
      },
      { timeoutMs: 10_000 }
    )
  } catch (error) {
    return transportFailure(error, request.requestPath)
  }

  if (!response.ok) {
    return hostReportedFailure(response.error.message, request.requestPath)
  }

  let accepted: ReturnType<typeof markdownLinkPathResolve.interpret>
  try {
    accepted = markdownLinkPathResolve.interpret(response)
  } catch {
    return openFailed(request.requestPath)
  }
  if (!accepted.accepted) {
    return openFailed(request.requestPath)
  }
  const resolved = accepted.value
  if (!resolved.exists) {
    return {
      ok: false,
      kind: 'not-found',
      message: translate('files.markdownFileLink.notFound', 'File not found on host: {{path}}', {
        path: request.requestPath
      })
    }
  }
  if (resolved.isDirectory) {
    return {
      ok: false,
      kind: 'directory',
      message: translate('files.markdownFileLink.directory', 'Cannot open directory: {{path}}', {
        path: request.requestPath
      })
    }
  }

  const resolvedWorktreeId = resolved.worktree ?? params.worktreeId
  const relayed =
    params.executionHost && params.executionHost !== LOCAL_EXECUTION_HOST_ID
      ? params.executionHost
      : undefined
  const resolvedWorktreeName =
    resolvedWorktreeId === params.worktreeId ? params.worktreeName : undefined
  const sharedParams = {
    hostId: params.hostId,
    ...workspaceRouteParams(relayed),
    worktreeId: resolvedWorktreeId,
    ...(request.line !== null ? { line: String(request.line) } : {}),
    ...(request.line === null && target.anchor ? { anchor: target.anchor } : {}),
    ...(request.column !== null ? { column: String(request.column) } : {}),
    ...(resolvedWorktreeName ? { worktreeName: resolvedWorktreeName } : {})
  }
  const { openTarget } = resolved
  if (openTarget?.kind === 'unsupported') {
    return hostReportedFailure(openTarget.reason, request.requestPath)
  }
  if (openTarget?.kind === 'absolute-file') {
    return {
      ok: true,
      href: createMobileFilePreviewHref({
        ...sharedParams,
        source: 'terminalArtifact',
        absolutePath: openTarget.absolutePath,
        grantId: openTarget.grantId,
        ...(openTarget.readOnly ? { readOnly: '1' as const } : {}),
        pathText: request.requestPath,
        ...(request.cwd ? { cwd: request.cwd } : {}),
        name: displayNameFromPreviewPath(openTarget.absolutePath)
      })
    }
  }
  const relativePath = openTarget ? openTarget.relativePath : resolved.relativePath
  return {
    ok: true,
    href: createMobileFilePreviewHref({
      ...sharedParams,
      source: 'worktree',
      relativePath,
      name: displayNameFromPreviewPath(relativePath)
    })
  }
}
