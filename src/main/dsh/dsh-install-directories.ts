import { join } from 'node:path'
import { isLocalWindowsDrivePath } from '#shared/shell/command-resolution/windows-codex-msix-parsing'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { windowsRegisteredInstallDirectories } from '../windows/windows-registered-install-directories'

// electron-builder's APP_GUID for DSH: UUID v5 of com.deepseek.dsh.
const WINDOWS_INSTALL_KEY = 'Software\\1bf39983-50d0-5fe0-9ef4-cece76f67c5e'

/** Where DSH's installers put its command, for a lookup that PATH misses. */
export function dshInstallDirectories(input: {
  env: Readonly<Record<string, string | undefined>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  if (process.platform === 'darwin') {
    return [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin',
      join(
        homePath,
        'Applications',
        'DeepSeek Harness.app',
        'Contents',
        'Resources',
        'runtime',
        'cli',
        'bin'
      ),
      join(homePath, '.local', 'bin'),
      '/usr/local/bin'
    ]
  }
  if (process.platform === 'win32') {
    const localAppData =
      readEnvironmentVariable(env, 'LOCALAPPDATA')?.trim() || join(homePath, 'AppData', 'Local')
    const programFiles = readEnvironmentVariable(env, 'ProgramFiles')?.trim() || 'C:\\Program Files'
    // Each folder becomes one search path entry: never a share, never a second entry.
    const registered = windowsRegisteredInstallDirectories(WINDOWS_INSTALL_KEY).filter(
      (dir) => isLocalWindowsDrivePath(dir) && !/[;\0\r\n"]/.test(dir)
    )
    const installs = [
      join(localAppData, 'Programs', 'DeepSeek Harness'),
      join(programFiles, 'DeepSeek Harness'),
      ...registered
    ]
    return [...new Set(installs.map((dir) => join(dir, 'resources', 'runtime', 'cli', 'bin')))]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}
