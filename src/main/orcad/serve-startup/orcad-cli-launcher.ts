import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ORCAD_CLI_ENTRY_FILENAME,
  ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { nodeFileContentsEqual } from '../../../shared/file-content/node-file-content-equality'
import { CLI_COMMAND_NAME } from '../../../shared/app-lifecycle/identity/product-identity'
import { buildUnixCliLauncher } from '../../cli/launchers/cli-dev-launcher'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { resolveOrcadInstallRoot, resolveUserDataPath } from '../host-runtime/orcad-app-paths'

// The native Windows launcher selects server mode when this sibling config exists.
export const ORCAD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME = 'kairo-launcher.cfg'
const RETIRED_LAUNCHER_SUFFIX = '.retired'

let launcherPath: string | null = null

export function getOrcadCliLauncherPath(): string | null {
  return launcherPath
}

export async function prepareOrcadCliLauncher(): Promise<void> {
  launcherPath = null
  const installRoot = resolveOrcadInstallRoot()
  const entry = join(installRoot, ...ORCAD_CLI_ENTRY_FILENAME.split('/'))
  // Older slots and source-only runs may lack the CLI.
  if (!existsSync(entry)) {
    return
  }
  const userDataPath = resolveUserDataPath()
  const binDir = join(userDataPath, 'cli', 'bin')
  if (process.platform === 'win32') {
    launcherPath = await prepareWindowsLauncher(installRoot, entry, userDataPath, binDir)
    return
  }
  const script = buildUnixCliLauncher(process.execPath, entry, userDataPath, 'node')
  await mkdir(binDir, { recursive: true })
  // Older clients type the Linux desktop `kairo claude-teams` into server terminals.
  const names = process.platform === 'linux' ? ['kairo', 'orca', 'orca-ide'] : ['kairo', 'orca']
  for (const name of names) {
    const path = join(binDir, name)
    const current = await readFile(path, 'utf8').catch(() => null)
    if (current !== script) {
      writeFileAtomically(path, script, { mode: 0o700 })
    }
    await chmod(path, 0o700)
  }
  launcherPath = join(binDir, 'kairo')
}

export function buildWindowsCliLauncherConfig(
  nodePath: string,
  cliEntryPath: string,
  userDataPath: string
): string {
  return `node=${nodePath}\ncli=${cliEntryPath}\nuser-data=${userDataPath}\n`
}

/** Native exe preserves arguments that cmd.exe reparses through batch %*. */
async function prepareWindowsLauncher(
  installRoot: string,
  entry: string,
  userDataPath: string,
  binDir: string
): Promise<string | null> {
  const source = join(installRoot, ...ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/'))
  if (!existsSync(source)) {
    return null
  }
  const path = join(binDir, `${CLI_COMMAND_NAME}.exe`)
  await mkdir(binDir, { recursive: true })
  await removeRetiredLaunchers(binDir)
  const binary = await readFile(source)
  // The legacy `orca.exe` alias keeps upstream clients running against this server working.
  for (const name of [CLI_COMMAND_NAME, 'orca']) {
    const launcherPath = join(binDir, `${name}.exe`)
    if (await nodeFileContentsEqual(launcherPath, binary).catch(() => false)) {
      continue
    }
    try {
      writeFileAtomically(launcherPath, binary)
    } catch {
      // Windows locks running images against overwrite but allows retirement by rename.
      await rename(launcherPath, `${launcherPath}.${randomUUID()}${RETIRED_LAUNCHER_SUFFIX}`)
      writeFileAtomically(launcherPath, binary)
    }
  }
  const config = buildWindowsCliLauncherConfig(process.execPath, entry, userDataPath)
  for (const name of [ORCAD_WINDOWS_CLI_LAUNCHER_CONFIG_FILENAME, 'orca-launcher.cfg']) {
    const configPath = join(binDir, name)
    if ((await readFile(configPath, 'utf8').catch(() => null)) !== config) {
      writeFileAtomically(configPath, config)
    }
  }
  return path
}

async function removeRetiredLaunchers(binDir: string): Promise<void> {
  const names = await readdir(binDir).catch(() => [])
  await Promise.all(
    names
      .filter(
        (name) =>
          (name.startsWith(`${CLI_COMMAND_NAME}.exe.`) || name.startsWith('orca.exe.')) &&
          name.endsWith(RETIRED_LAUNCHER_SUFFIX)
      )
      // Running retired images remain until a later cleanup.
      .map((name) => rm(join(binDir, name), { force: true }).catch(() => {}))
  )
}
