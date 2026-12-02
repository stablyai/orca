import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, chmod, copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import {
  getDaemonHostRootDir,
  isPackagedElectronWin32
} from '../executable-host/windows/daemon-host-relocation'

export function shouldRelocateRustDaemonBinary(candidate: string): boolean {
  if (process.platform === 'win32') {
    return isPackagedElectronWin32()
  }
  if (process.platform === 'linux') {
    return candidate.startsWith('/tmp/.mount_') || Boolean(process.env.APPIMAGE)
  }
  if (process.platform === 'darwin') {
    return hasAppEnvironment() && getAppEnvironment().isPackaged()
  }
  return false
}

/** Stages `orca-terminal-host` outside volatile install/mount roots so updates never sever live PTYs. */
export async function relocateRustDaemonBinary(
  sourcePath: string,
  binName: string
): Promise<string | null> {
  try {
    const hash = createHash('sha256')
      .update(await readFile(sourcePath))
      .digest('hex')
      .slice(0, 16)
    // Sibling root outside getDaemonHostRootDir() so Node's pruneOldDaemonHosts walk never reclaims it.
    const stageDir = join(dirname(getDaemonHostRootDir()), 'rust-daemon-host', hash)
    const stagedPath = join(stageDir, binName)
    const accessMode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    try {
      await access(stagedPath, accessMode)
      return stagedPath
    } catch {
      // Not staged yet.
    }
    await mkdir(stageDir, { recursive: true })
    const tmpPath = join(stageDir, `.orca-terminal-host.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await copyFile(sourcePath, tmpPath)
      if (process.platform !== 'win32') {
        await chmod(tmpPath, 0o755)
      }
      await renameWithWindowsRetry(tmpPath, stagedPath)
      return stagedPath
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {})
      try {
        await access(stagedPath, accessMode)
        return stagedPath
      } catch {
        throw error
      }
    }
  } catch (error) {
    console.warn('[daemon] failed to relocate orca-terminal-host, falling back to Node:', error)
    return null
  }
}
