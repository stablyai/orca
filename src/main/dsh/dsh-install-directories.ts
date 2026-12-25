import { join } from 'node:path'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'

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
    return [
      join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
      join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    ]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}
