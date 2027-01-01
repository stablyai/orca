import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { getBundledLauncherPath } from '../cli/packaged-assets/bundled-cli-launcher-path'

export type WindowsHostMemory = {
  total: number
  available: number
  commitTotal: number
  commitFree: number
}

export function parseWindowsHostMemory(stdout: string): WindowsHostMemory | null {
  const words = stdout.trim().split(/\s+/)
  if (words.length !== 4) {
    return null
  }
  const [total, available, commitTotal, commitFree] = words.map(Number)
  if (
    total === undefined ||
    available === undefined ||
    commitTotal === undefined ||
    commitFree === undefined ||
    ![total, available, commitTotal, commitFree].every(
      (value) => Number.isSafeInteger(value) && value >= 0
    ) ||
    total === 0 ||
    commitTotal === 0 ||
    available > total ||
    commitFree > commitTotal
  ) {
    return null
  }
  return { total, available, commitTotal, commitFree }
}

export function windowsHostMemoryLauncher(): string | null {
  if (process.platform !== 'win32' || !hasAppEnvironment()) {
    return null
  }
  const app = getAppEnvironment()
  return (
    app.getCliLauncherPath?.() ??
    (app.isPackaged()
      ? getBundledLauncherPath('win32', process.resourcesPath)
      : join(app.getAppPath(), 'native', 'windows-cli-launcher', '.build', 'orca.exe'))
  )
}

export async function readWindowsHostMemory(
  launcher: string | null = windowsHostMemoryLauncher()
): Promise<WindowsHostMemory | null> {
  if (!launcher) {
    return null
  }
  try {
    const result = await runProcess({
      program: launcher,
      args: ['--orca-host-memory'],
      timeoutMs: 1_000,
      maxOutputBytes: 256
    })
    return result.code === 0 && !result.timedOut ? parseWindowsHostMemory(result.stdout) : null
  } catch {
    return null
  }
}
