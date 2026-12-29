import { readFileSync } from 'node:fs'
import { join, win32 } from 'node:path'

export const PORTABLE_ZIP = 'orca-windows-x64-portable.zip'

function findPortableRoot(): string | undefined {
  if (process.platform !== 'win32' || !process.resourcesPath) {
    return undefined
  }
  const application = win32.dirname(process.execPath)
  if (win32.basename(application).toLowerCase() !== 'app') {
    return undefined
  }
  try {
    const marker = readFileSync(join(process.resourcesPath, 'package-type'), 'utf8')
    return marker.trim() === 'portable' ? win32.dirname(application) : undefined
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
    return undefined
  }
}

/** The folder holding `app` and `data`, or undefined outside a Windows portable copy. */
export const portableRoot = findPortableRoot()
export const portableWorkspaceDir = portableRoot && win32.join(portableRoot, 'workspaces')
