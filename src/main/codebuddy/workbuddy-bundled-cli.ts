// The CodeBuddy CLI that ships inside Tencent's WorkBuddy desktop app.

import { constants, type Dirent } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isLocalWindowsDrivePath } from '#shared/shell/command-resolution/windows-codex-msix-parsing'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { StructuredAgentCommand } from '../native-chat/agent-launch/structured-agent-command-resolution'
import { windowsRegisteredInstallDirectories } from '../windows/windows-registered-install-directories'

const WORKBUDDY_APP_NAMES = ['WorkBuddy', 'WorkBuddy AI'] as const
const LINUX_INSTALL_ROOTS = ['/opt/WorkBuddy', '/opt/WorkBuddy AI']
const LINUX_ELECTRON_NAMES = ['workbuddy', 'workbuddy-ai']
const CLI_BIN_SEGMENTS = ['app.asar.unpacked', 'cli', 'bin'] as const
// Versioned installs keep a bootstrapper at the root, so only the version folder's exe runs its script.
const VERSIONED_ELECTRON_NAMES = [
  'WorkBuddy-app.exe',
  'WorkBuddyAI-app.exe',
  'WorkBuddy AI-app.exe',
  'WorkBuddy.exe',
  'WorkBuddyAI.exe',
  'WorkBuddy AI.exe'
]
const LEGACY_ELECTRON_NAMES = ['WorkBuddy.exe', 'WorkBuddyAI.exe', 'WorkBuddy AI.exe']
const VERSION_DIR_PATTERN =
  /^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,9}))?$/
const WINDOWS_UNINSTALL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'

const allows = (path: string, mode: number): Promise<boolean> =>
  access(path, mode).then(
    () => true,
    () => false
  )

/** The app's Electron and the CLI script under `resources`, when both are usable. */
async function electronLaunch(
  resources: string,
  electronPaths: readonly string[]
): Promise<StructuredAgentCommand | null> {
  const script = join(resources, ...CLI_BIN_SEGMENTS, 'codebuddy')
  if (!(await allows(script, constants.R_OK))) {
    return null
  }
  for (const electron of electronPaths) {
    if (await allows(electron, constants.X_OK)) {
      return { command: electron, prefixArgs: [script] }
    }
  }
  return null
}

const launchInFolder = (
  folder: string,
  electronNames: readonly string[]
): Promise<StructuredAgentCommand | null> =>
  electronLaunch(
    join(folder, 'resources'),
    electronNames.map((name) => join(folder, name))
  )

function compareVersionsDescending(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    const difference = (right[i] ?? 0) - (left[i] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

/** The activated version first, then the other installed ones from newest. */
async function installedVersions(root: string, entries: readonly Dirent[]): Promise<string[]> {
  const record = await readFile(join(root, 'activation.record'), 'utf8').catch(() => '')
  const [header, , state, version = ''] = record.split(/\r?\n/)
  const activated =
    header === 'WB-ACTIVATION-1' &&
    (state === 'healthy' || state === 'pending') &&
    VERSION_DIR_PATTERN.test(version)
      ? [version]
      : []
  const onDisk = entries
    .filter((entry) => entry.isDirectory() && VERSION_DIR_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareVersionsDescending)
  return [...new Set([...activated, ...onDisk])]
}

function windowsInstallRoots(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string
): string[] {
  const localAppData =
    readEnvironmentVariable(env, 'LOCALAPPDATA')?.trim() || join(homePath, 'AppData', 'Local')
  const programFiles = readEnvironmentVariable(env, 'ProgramFiles')?.trim() || 'C:\\Program Files'
  const registered = WORKBUDDY_APP_NAMES.flatMap((appName) => [
    `Software\\${appName}`,
    `${WINDOWS_UNINSTALL_KEY}\\${appName}`
  ])
    .flatMap((key) => windowsRegisteredInstallDirectories(key))
    .filter((dir) => isLocalWindowsDrivePath(dir) && !/[;\0\r\n"]/.test(dir))
  const roots = [
    ...[join(localAppData, 'Programs'), localAppData, programFiles].flatMap((parent) =>
      WORKBUDDY_APP_NAMES.map((appName) => join(parent, appName))
    ),
    ...registered
  ]
  return [
    ...new Map(roots.map((root) => [root.replace(/[\\/]+$/, '').toLowerCase(), root])).values()
  ]
}

async function windowsLaunch(root: string): Promise<StructuredAgentCommand | null> {
  let entries: Dirent[]
  try {
    entries = await readdir(join(root, 'versions'), { withFileTypes: true })
  } catch (error) {
    // A versioned install's root executable is only a bootstrapper, so fall back to it only
    // when there is no `versions` folder, not when one can't be read.
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? launchInFolder(root, LEGACY_ELECTRON_NAMES)
      : null
  }
  for (const version of await installedVersions(root, entries)) {
    const launch = await launchInFolder(join(root, 'versions', version), VERSIONED_ELECTRON_NAMES)
    if (launch) {
      return launch
    }
  }
  return null
}

/** Runs the bundled script on the app's own Electron, so the host needs no `node`. */
export async function resolveWorkBuddyLaunchCommand({
  env,
  homePath,
  linuxRoots = LINUX_INSTALL_ROOTS
}: {
  env: Readonly<Record<string, string | undefined>>
  homePath: string
  linuxRoots?: readonly string[]
}): Promise<StructuredAgentCommand | null> {
  const candidates: (() => Promise<StructuredAgentCommand | null>)[] = []
  if (process.platform === 'darwin') {
    for (const applications of [join(homePath, 'Applications'), '/Applications']) {
      for (const appName of WORKBUDDY_APP_NAMES) {
        const contents = join(applications, `${appName}.app`, 'Contents')
        candidates.push(() =>
          electronLaunch(join(contents, 'Resources'), [join(contents, 'MacOS', 'Electron')])
        )
      }
    }
  } else if (process.platform === 'linux') {
    candidates.push(...linuxRoots.map((root) => () => launchInFolder(root, LINUX_ELECTRON_NAMES)))
  } else if (process.platform === 'win32') {
    candidates.push(...windowsInstallRoots(env, homePath).map((root) => () => windowsLaunch(root)))
  }
  for (const candidate of candidates) {
    const launch = await candidate()
    if (launch) {
      return launch
    }
  }
  return null
}

export function isWorkBuddyElectronExecutable(command: string): boolean {
  const path = command.replaceAll('\\', '/')
  return (
    /(?:^|\/)WorkBuddy(?: ?AI)?(?:-app)?\.exe$/i.test(path) ||
    /\/WorkBuddy(?: ?AI)?\.app\/Contents\/MacOS\/Electron$/i.test(path) ||
    /\/WorkBuddy(?: ?AI)?\/workbuddy(?:-ai)?$/i.test(path)
  )
}

/** `hostCommand`: the program running `command` as a script, which vouches for a custom install folder. */
export function isWorkBuddyBundledCodebuddyCommand(command: string, hostCommand?: string): boolean {
  const path = command.replaceAll('\\', '/')
  return (
    /(?:^|\/)WorkBuddy(?: ?AI)?(?:\.app\/Contents|\/versions\/[^/]+)?\/resources\/app\.asar\.unpacked\/cli\/bin\/codebuddy$/i.test(
      path
    ) ||
    (hostCommand !== undefined &&
      isWorkBuddyElectronExecutable(hostCommand) &&
      /\/resources\/app\.asar\.unpacked\/cli\/bin\/codebuddy$/i.test(path))
  )
}

export function workBuddyDownloadUrl(command: string): string {
  return /(?:^|\/)WorkBuddy ?AI(?:\.app)?(?:\/|$)|(?:^|\/)WorkBuddy ?AI(?:-app)?\.exe$/i.test(
    command.replaceAll('\\', '/')
  )
    ? 'https://www.workbuddy.ai/'
    : 'https://www.workbuddy.cn/'
}
