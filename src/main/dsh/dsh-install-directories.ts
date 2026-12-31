import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  createBoundedAsyncCache,
  isLocalWindowsDrivePath
} from '#shared/shell/command-resolution/windows-codex-msix-parsing'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { onAgentsRefreshedOnHost } from '../preflight/agents-refreshed-on-host'
import { decodeRegExeOutput } from '../windows/reg-exe-output-decoding'

const registeredDirs = createBoundedAsyncCache<string[]>()
onAgentsRefreshedOnHost((userInitiated) => {
  if (userInitiated) {
    registeredDirs.clear()
  }
})

async function queryRegistry(signal: AbortSignal, key: string, ...args: string[]): Promise<string> {
  try {
    const result = await runProcess({
      program: windowsSystem32Binary('reg.exe'),
      args: ['query', key, ...args],
      captureStdoutAsBytes: true,
      signal
    })
    return result.code === 0 && !result.timedOut && result.stdoutBytes
      ? await waitForPromiseWithSignal(decodeRegExeOutput(result.stdoutBytes), signal)
      : ''
  } catch {
    return ''
  }
}

async function registeredDshDirs(root: string, signal: AbortSignal): Promise<string[]> {
  const key = join(root, 'Microsoft', 'Windows', 'CurrentVersion', 'Uninstall')
  const prefix = `${key.toLowerCase()}\\`
  const matches = await queryRegistry(signal, key, '/s', '/f', 'DeepSeek Harness', '/d', '/e')
  const dirs: string[] = []
  for (const entry of matches.trim().split(/\r?\n(?=HKEY_)/i)) {
    if (signal.aborted) {
      break
    }
    const [subkey] = entry.split(/\r?\n/, 1)
    if (
      !subkey.toLowerCase().startsWith(prefix) ||
      subkey.slice(prefix.length).includes('\\') ||
      !/^[ \t]*DisplayName[ \t]+REG_SZ[ \t]+DeepSeek Harness[ \t]*$/im.test(entry)
    ) {
      continue
    }
    const values = await queryRegistry(signal, subkey, '/v', 'InstallLocation')
    if (signal.aborted) {
      break
    }
    const location = /^[ \t]*InstallLocation[ \t]+REG_SZ[ \t]+(.+?)[ \t]*$/im.exec(values)?.[1]
    // Each entry becomes one directory on the search path. Never add a share or a second entry.
    if (!location || !isLocalWindowsDrivePath(location) || /[;\0\r\n"]/.test(location)) {
      continue
    }
    const bin = join(location, 'resources', 'runtime', 'cli', 'bin')
    // A drive letter can point to a disconnected share. Bound the wait even though stat cannot abort.
    const launcher = await waitForPromiseWithSignal(stat(join(bin, 'dsh.cmd')), signal).catch(
      () => null
    )
    if (launcher?.isFile()) {
      dirs.push(bin)
    }
  }
  return dirs
}

async function windowsDshDirs(): Promise<string[]> {
  const roots = [
    'HKEY_CURRENT_USER\\Software',
    'HKEY_LOCAL_MACHINE\\Software',
    'HKEY_LOCAL_MACHINE\\Software\\WOW6432Node'
  ]
  // All lookups share a deadline, including reads of individual matching entries.
  const signal = AbortSignal.timeout(2_000)
  return (await Promise.all(roots.map((root) => registeredDshDirs(root, signal)))).flat()
}

/** Where DSH's installers put its command, for a lookup that PATH misses. */
export async function dshInstallDirectories(input: {
  env: Readonly<Record<string, string | undefined>>
  homePath: string
}): Promise<string[]> {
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
    const dirs = [
      join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin'),
      join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin')
    ]
    return [...new Set([...dirs, ...(await registeredDirs.getOrLoad('dsh', windowsDshDirs))])]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}
