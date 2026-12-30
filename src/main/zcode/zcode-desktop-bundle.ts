import { access, realpath } from 'node:fs/promises'
import { platform } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export async function findBundledElectronExecutable(bundlePath: string): Promise<string | null> {
  const resourcesDir = dirname(dirname(bundlePath))
  if (platform() === 'darwin') {
    const macExe = join(dirname(resourcesDir), 'MacOS', 'ZCode')
    return (await fileExists(macExe)) ? macExe : null
  }
  const appRoot = dirname(resourcesDir)
  const exe = platform() === 'win32' ? join(appRoot, 'ZCode.exe') : join(appRoot, 'zcode')
  return (await fileExists(exe)) ? exe : null
}

/** The bundled CLI script when `executable` is the ZCode Desktop app, which opens a window if run directly. */
export async function findDesktopExecutableBundle(executable: string): Promise<string | null> {
  if (!isAbsolute(executable)) {
    return null
  }
  // Linux packages put a symlink to the app on PATH.
  const program = await realpath(executable).catch(() => executable)
  const resourcesDir =
    platform() === 'darwin'
      ? join(dirname(program), '..', 'Resources')
      : join(dirname(program), 'resources')
  const bundlePath = join(resourcesDir, 'glm', 'zcode.cjs')
  if (!(await fileExists(bundlePath))) {
    return null
  }
  const desktopExe = await findBundledElectronExecutable(bundlePath)
  // `relative` ignores case on Windows.
  return desktopExe && relative(desktopExe, program) === '' ? bundlePath : null
}
