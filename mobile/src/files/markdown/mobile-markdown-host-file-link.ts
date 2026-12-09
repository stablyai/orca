import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike
} from '../../../../src/shared/file-access/cross-platform-path'
import { translate } from '../../i18n/mobile-i18n'
import { terminalPathRefusalCopy } from '../terminal-artifacts/terminal-path-refusal-copy'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import {
  terminalArtifactPathResolve,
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

export type MobileMarkdownHostPathRequest = {
  requestPath: string
  cwd?: string
  line: number | null
  column: number | null
}

export type MobileMarkdownHostFileLinkResult =
  | { ok: true; href: MobileFilePreviewHref }
  | { ok: false; kind: 'invalid' | 'directory' | 'not-found' | 'error'; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function openFailed(
  path: string,
  kind: 'invalid' | 'error' = 'error'
): MobileMarkdownHostFileLinkResult {
  return {
    ok: false,
    kind,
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
export function relativePathFromWorktreeRoot(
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
  pathText: string
): MobileMarkdownHostPathRequest | null {
  const { path, line, column } = splitFilePathLineSuffix(pathText)
  if (!path || path.includes('\0')) {
    return null
  }
  if (isRuntimePathAbsolute(path) || isWindowsAbsolutePathLike(path) || /^~[\\/]/.test(path)) {
    return { requestPath: path, line, column }
  }
  if (params.source === 'terminalArtifact' && params.absolutePath) {
    const cwd = parentDirectoryOfAbsolutePath(params.absolutePath)
    return cwd ? { requestPath: path, cwd, line, column } : null
  }
  // Chat attachments live in Orca's internal store, so relative links resolve against the chat's workspace root.
  if (params.source === 'chatAttachment') {
    if (WINDOWS_DRIVE_RELATIVE_PATTERN.test(path)) {
      return null
    }
    const requestPath = relativePathFromWorktreeRoot('', path)
    return requestPath ? { requestPath, line, column } : null
  }
  if (params.relativePath) {
    const requestPath = relativePathFromWorktreeRoot(params.relativePath, path)
    return requestPath ? { requestPath, line, column } : null
  }
  return null
}

function transportErrorMessage(error: unknown, path: string): string {
  const raw = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  if (TIMEOUT_PATTERN.test(raw)) {
    return path
      ? translate('files.markdownFileLink.timedOut', 'Timed out opening {{path}}', { path })
      : translate('files.markdownFileLink.timedOutHost', 'Timed out waiting for the host')
  }
  if (raw && !RAW_TRANSPORT_DETAIL_PATTERN.test(raw) && raw.length <= 160) {
    return raw
  }
  return path
    ? translate('files.markdownFileLink.openFailed', "Couldn't open {{path}}", { path })
    : translate('files.filePreviewScreen.openFailed', 'Unable to open file')
}

/** Resolve a Markdown file link on the file-owning execution host and return an in-app preview href. */
export async function resolveMobileMarkdownHostFileLink(
  client: MobileFilePreviewRpcSender,
  params: MobileFilePreviewRouteParams,
  pathText: string
): Promise<MobileMarkdownHostFileLinkResult> {
  const request = buildMobileMarkdownHostPathRequest(params, pathText)
  if (!request) {
    return openFailed(pathText, 'invalid')
  }

  let response: Awaited<ReturnType<typeof terminalArtifactPathResolve.request>>
  try {
    response = await terminalArtifactPathResolve.request(
      client,
      {
        worktree: `id:${params.worktreeId}`,
        pathText: request.requestPath,
        crossWorkspace: true,
        ...(request.cwd ? { cwd: request.cwd } : {})
      },
      { timeoutMs: 10_000 }
    )
  } catch (error) {
    return { ok: false, kind: 'error', message: transportErrorMessage(error, request.requestPath) }
  }

  if (!response.ok) {
    const message = terminalPathRefusalCopy(response.error.message).trim()
    return message ? { ok: false, kind: 'error', message } : openFailed(request.requestPath)
  }

  let resolved: Record<string, unknown>
  try {
    const accepted = terminalArtifactPathResolve.interpret(response)
    // Validate the unsalvaged wire result so malformed openTarget/readOnly fields are rejected instead of stripped.
    if (!accepted.accepted || !isRecord(response.result)) {
      return openFailed(request.requestPath)
    }
    resolved = response.result
  } catch {
    return openFailed(request.requestPath)
  }

  if (typeof resolved.exists !== 'boolean' || typeof resolved.isDirectory !== 'boolean') {
    return openFailed(request.requestPath)
  }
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

  let resolvedWorktreeId = params.worktreeId
  if (resolved.worktree !== undefined) {
    if (typeof resolved.worktree !== 'string' || resolved.worktree.trim().length === 0) {
      return openFailed(request.requestPath)
    }
    resolvedWorktreeId = resolved.worktree.trim()
  }
  const resolvedWorktreeName =
    resolvedWorktreeId === params.worktreeId ? params.worktreeName : undefined
  const locationParams = {
    ...(request.line !== null ? { line: String(request.line) } : {}),
    ...(request.column !== null ? { column: String(request.column) } : {}),
    ...(resolvedWorktreeName ? { worktreeName: resolvedWorktreeName } : {})
  }

  if (resolved.openTarget !== undefined) {
    if (!isRecord(resolved.openTarget)) {
      return openFailed(request.requestPath)
    }
    const openTarget = resolved.openTarget
    if (openTarget.kind === 'absolute-file') {
      const targetAbsolutePath = nonEmptyString(openTarget.absolutePath)
      const targetGrantId = nonEmptyString(openTarget.grantId)
      const validReadOnly =
        openTarget.readOnly === undefined || typeof openTarget.readOnly === 'boolean'
      if (!targetAbsolutePath || !targetGrantId || !validReadOnly) {
        return openFailed(request.requestPath)
      }
      return {
        ok: true,
        href: createMobileFilePreviewHref({
          hostId: params.hostId,
          worktreeId: resolvedWorktreeId,
          source: 'terminalArtifact',
          absolutePath: targetAbsolutePath,
          grantId: targetGrantId,
          ...(openTarget.readOnly === true ? { readOnly: '1' as const } : {}),
          pathText: request.requestPath,
          ...(request.cwd ? { cwd: request.cwd } : {}),
          name: displayNameFromPreviewPath(targetAbsolutePath),
          ...locationParams
        })
      }
    }
    if (openTarget.kind === 'worktree-file') {
      const targetRelativePath = nonEmptyString(openTarget.relativePath)
      if (!targetRelativePath) {
        return openFailed(request.requestPath)
      }
      return {
        ok: true,
        href: createMobileFilePreviewHref({
          hostId: params.hostId,
          worktreeId: resolvedWorktreeId,
          source: 'worktree',
          relativePath: targetRelativePath,
          name: displayNameFromPreviewPath(targetRelativePath),
          ...locationParams
        })
      }
    }
    return openFailed(request.requestPath)
  }

  const fallbackRelativePath = nonEmptyString(resolved.relativePath)
  if (!fallbackRelativePath) {
    return openFailed(request.requestPath)
  }
  return {
    ok: true,
    href: createMobileFilePreviewHref({
      hostId: params.hostId,
      worktreeId: resolvedWorktreeId,
      source: 'worktree',
      relativePath: fallbackRelativePath,
      name: displayNameFromPreviewPath(fallbackRelativePath),
      ...locationParams
    })
  }
}
