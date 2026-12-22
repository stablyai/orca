import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { mkdirSync, writeFileSync, chmodSync, statSync, unlinkSync } from 'node:fs'

import { dirname, join } from 'node:path'

import { randomUUID } from 'node:crypto'
import { grantDirAcl } from '../../../windows/windows-directory-acl'
import { rethrowFileWriteError } from '../../../filesystem/file-write-error'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { renameOverLockedTarget } from './locked-executable-rename'

// Atomic replacement protects scripts being read by in-flight hooks.
export function writeManagedScript(
  scriptPath: string,
  content: string | Buffer,
  options: { moveLockedTargetAside?: boolean } = {}
): void {
  try {
    publishManagedScript(scriptPath, content, options.moveLockedTargetAside === true)
  } catch (error) {
    // Orca's own script is not a settings file the user can fix.
    rethrowFileWriteError(error, '')
  }
}

function publishManagedScript(
  scriptPath: string,
  content: string | Buffer,
  moveLockedTargetAside: boolean
): void {
  const dir = dirname(scriptPath)
  mkdirSync(dir, { recursive: true })

  if (existsSync(scriptPath)) {
    try {
      if (readFileSync(scriptPath).equals(Buffer.from(content))) {
        // chmod bumps ctime, so only repair the mode when it is actually wrong.
        if (process.platform !== 'win32' && (statSync(scriptPath).mode & 0o7777) !== 0o755) {
          chmodSync(scriptPath, 0o755)
        }
        return
      }
    } catch {
      // Fall through to the atomic write path.
    }
  }

  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  try {
    writeScriptWithAclRetry(tmpPath, content)
    // Publish with execute permission so POSIX guards never skip a newly installed script.
    if (process.platform !== 'win32') {
      chmodSync(tmpPath, 0o755)
    }
    renameOverLockedTarget(tmpPath, scriptPath, moveLockedTargetAside)
    observeFilePublication(scriptPath, content)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}

// Retry Windows EPERM once after repairing a restrictive directory ACL.
function writeScriptWithAclRetry(scriptPath: string, content: string | Buffer): void {
  try {
    writeFileSync(scriptPath, content, 'utf-8')
  } catch (error) {
    if (isPermissionError(error) && process.platform === 'win32') {
      try {
        grantDirAcl(dirname(scriptPath))
        writeFileSync(scriptPath, content, 'utf-8')
        return
      } catch {
        // a failed grant is not actionable; re-throw the original EPERM
      }
    }
    throw error
  }
}
