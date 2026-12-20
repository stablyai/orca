import {
  CATALOG_GIT_MISSING,
  CATALOG_WINDOWS_GIT_MISSING
} from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { isMissingGitBinaryError } from '../../git/command-runner/process-capture/exec-error'

export function rethrowMissingCatalogGit(cause: unknown): never {
  if (!isMissingGitBinaryError(cause)) {
    throw cause
  }
  const code = process.platform === 'win32' ? CATALOG_WINDOWS_GIT_MISSING : CATALOG_GIT_MISSING
  console.warn('[plugins] catalog refresh failed: spawn git ENOENT', code)
  // The trailing code survives Electron flattening a rejected IPC call to its message.
  throw Object.assign(new Error(`Git not found on PATH: ${code}`, { cause }), { code })
}
