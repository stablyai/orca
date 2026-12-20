import {
  CATALOG_GIT_MISSING,
  CATALOG_WSL_UNAVAILABLE,
  isCatalogWslUnavailable,
  CATALOG_WINDOWS_GIT_MISSING
} from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { win32 } from 'node:path'
import { isMissingCommandBinaryError } from '../../git/command-runner/process-capture/exec-error'

export function isMissingCatalogGit(error: unknown): boolean {
  if (!(error instanceof Error) || !isMissingCommandBinaryError(error)) {
    return false
  }
  const { syscall = '' }: NodeJS.ErrnoException = error
  // A missing cwd retains the spawn fields but the Git runner replaces its message.
  return (
    error.message === `${syscall} ENOENT` &&
    /^git(?:\.exe)?$/i.test(win32.basename(syscall.slice('spawn '.length)))
  )
}

export function rethrowMissingCatalogGit(cause: unknown): never {
  if (isCatalogWslUnavailable(cause)) {
    throw Object.assign(
      new Error(
        `${cause instanceof Error ? cause.message : 'WSL unavailable'}: ${CATALOG_WSL_UNAVAILABLE}`,
        { cause }
      ),
      { code: CATALOG_WSL_UNAVAILABLE }
    )
  }
  if (!isMissingCatalogGit(cause)) {
    throw cause
  }
  const code = process.platform === 'win32' ? CATALOG_WINDOWS_GIT_MISSING : CATALOG_GIT_MISSING
  console.warn('[plugins] catalog refresh failed: spawn git ENOENT', code)
  // The trailing code survives Electron flattening a rejected IPC call to its message.
  throw Object.assign(new Error(`Git not found on PATH: ${code}`, { cause }), { code })
}
