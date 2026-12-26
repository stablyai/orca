import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { grantDirAclAsync } from '../../../windows/windows-directory-acl'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { renameOverLockedTargetAsync } from './locked-executable-rename'
import { isFileMissing } from '../../../../shared/errors/errno-code'

type ExistingScript = { exists: false } | { exists: true; content: Buffer | null }

async function readExistingScript(scriptPath: string): Promise<ExistingScript> {
  try {
    return { exists: true, content: await readFile(scriptPath) }
  } catch (error) {
    if (isFileMissing(error)) {
      return { exists: false }
    }
    try {
      await stat(scriptPath)
      return { exists: true, content: null }
    } catch (statError) {
      if (isFileMissing(statError)) {
        return { exists: false }
      }
      throw error
    }
  }
}

export async function scriptStillExists(scriptPath: string): Promise<boolean> {
  try {
    await stat(scriptPath)
    return true
  } catch (error) {
    if (isFileMissing(error)) {
      return false
    }
    throw error
  }
}

async function writeScriptWithAclRetry(
  scriptPath: string,
  content: string | Buffer
): Promise<void> {
  try {
    await writeFile(scriptPath, content, 'utf-8')
  } catch (error) {
    if (isPermissionError(error) && process.platform === 'win32') {
      try {
        await grantDirAclAsync(dirname(scriptPath))
        await writeFile(scriptPath, content, 'utf-8')
        return
      } catch {
        // Re-throw the original permission error.
      }
    }
    throw error
  }
}

// Refresh asynchronously without creating state for an absent CLI.
export async function refreshManagedScriptIfPresent(
  scriptPath: string,
  content: string | Buffer,
  options: { moveLockedTargetAside?: boolean } = {}
): Promise<boolean> {
  return writeManagedScriptAtomically(
    scriptPath,
    content,
    false,
    options.moveLockedTargetAside === true
  )
}

// Outside an explicit install, require a surviving managed script or registration first.
export async function restoreManagedScript(
  scriptPath: string,
  content: string | Buffer,
  options: { moveLockedTargetAside?: boolean; shouldContinue?: () => boolean } = {}
): Promise<void> {
  await mkdir(dirname(scriptPath), { recursive: true })
  await writeManagedScriptAtomically(
    scriptPath,
    content,
    true,
    options.moveLockedTargetAside === true,
    options.shouldContinue
  )
}

async function writeManagedScriptAtomically(
  scriptPath: string,
  content: string | Buffer,
  allowMissing: boolean,
  moveLockedTargetAside = false,
  shouldContinue?: () => boolean
): Promise<boolean> {
  const existing = await readExistingScript(scriptPath)
  if (!existing.exists && !allowMissing) {
    return false
  }
  if (existing.exists && existing.content?.equals(Buffer.from(content))) {
    // chmod bumps ctime, so only repair the mode when it is actually wrong.
    if (process.platform !== 'win32' && ((await stat(scriptPath)).mode & 0o7777) !== 0o755) {
      if (shouldContinue && !shouldContinue()) {
        return false
      }
      await chmod(scriptPath, 0o755)
    }
    return true
  }

  const tmpPath = join(dirname(scriptPath), `.${Date.now()}-${randomUUID()}.tmp`)
  try {
    await writeScriptWithAclRetry(tmpPath, content)
    if (process.platform !== 'win32') {
      await chmod(tmpPath, 0o755)
    }
    if (!allowMissing && !(await scriptStillExists(scriptPath))) {
      return false
    }
    if (shouldContinue && !shouldContinue()) {
      return false
    }
    await renameOverLockedTargetAsync(tmpPath, scriptPath, moveLockedTargetAside)
    return true
  } finally {
    await rm(tmpPath, { force: true }).catch(() => undefined)
  }
}
