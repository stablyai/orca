import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'

export function joinWorktreeRelativePath(rootPath: string, relativePath: string): string {
  const normalizedRelativePath = isWindowsAbsolutePathLike(rootPath)
    ? relativePath.replace(/\\/g, '/')
    : relativePath
  if (isWindowsAbsolutePathLike(rootPath)) {
    return win32.join(rootPath.replace(/\//g, '\\'), ...normalizedRelativePath.split('/'))
  }
  return posix.join(rootPath, ...normalizedRelativePath.split('/'))
}

export function normalizeRuntimeRelativePath(relativePath: string, rootPath?: string): string {
  const windowsSemantics = rootPath === undefined || isWindowsAbsolutePathLike(rootPath)
  const path = windowsSemantics ? relativePath.replace(/\\/g, '/') : relativePath
  if (path === '') {
    return ''
  }
  if (
    path.includes('\0') ||
    path.startsWith('/') ||
    (windowsSemantics ? /^[a-zA-Z]:/.test(path) : /^[a-zA-Z]:[\\/]/.test(path))
  ) {
    throw new Error('invalid_relative_path')
  }
  const normalized = path.replace(/\/+$/, '')
  if (!normalized || !isSafeRuntimeRelativePath(normalized)) {
    throw new Error('invalid_relative_path')
  }
  return normalized
}

function isSafeRuntimeRelativePath(relativePath: string): boolean {
  const parts = relativePath.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..')
}
