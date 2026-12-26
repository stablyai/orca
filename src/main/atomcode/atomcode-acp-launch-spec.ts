import { join } from 'node:path'
import { readAtomcodeConfiguredModel } from './atomcode-configured-model'

export const ATOMCODE_AGENT_ID = 'atomcode' as const
export const ATOMCODE_LAUNCH_TIMEOUT_MS = 1_800_000 // 30 min: heavy coding tasks exceed shorter timeouts

/**
 * AtomCode (AtomGit) CLI candidate binary locations, mirroring the install
 * layout used by the existing grok/dsh adapters (per-platform search paths).
 */
export function atomcodeInstallDirectories(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string
): string[] {
  if (process.platform === 'win32') {
    const localAppData = env['LOCALAPPDATA']?.trim() || join(homePath, 'AppData', 'Local')
    const programFiles = env['ProgramFiles']?.trim() || 'C:\\Program Files'
    return [
      join(localAppData, 'Programs', 'AtomCode', 'resources', 'runtime', 'cli', 'bin'),
      join(programFiles, 'AtomCode', 'resources', 'runtime', 'cli', 'bin'),
      join(localAppData, 'Programs', 'AtomCode')
    ]
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/AtomCode.app/Contents/Resources/runtime/cli/bin',
      join(
        homePath,
        'Applications',
        'AtomCode.app',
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
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

export type AtomcodeLaunchOptions = {
  env: Readonly<Record<string, string | undefined>>
  homePath?: string
}

export function buildAtomcodeLaunchOptions(input: AtomcodeLaunchOptions): {
  agentId: typeof ATOMCODE_AGENT_ID
  model: string
  launchArgs: readonly string[]
  binarySearchPaths: readonly string[]
  timeoutMs: number
} {
  const home = input.homePath ?? input.env['USERPROFILE'] ?? input.env['HOME'] ?? '~'
  const model = readAtomcodeConfiguredModel(input.env)
  return {
    agentId: ATOMCODE_AGENT_ID,
    model,
    launchArgs: ['-p', '--no-session-persistence', '-o', 'json', '--model', model],
    binarySearchPaths: atomcodeInstallDirectories(input.env, home),
    timeoutMs: ATOMCODE_LAUNCH_TIMEOUT_MS
  }
}

export function atomcodeHealthCheck(): { agentId: typeof ATOMCODE_AGENT_ID; healthy: true } {
  return { agentId: ATOMCODE_AGENT_ID, healthy: true }
}
