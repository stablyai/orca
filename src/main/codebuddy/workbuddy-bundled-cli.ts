// The CodeBuddy CLI that ships inside Tencent's WorkBuddy desktop app.

import { constants, type Dirent } from 'node:fs'
import { access, readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isLocalWindowsDrivePath } from '#shared/shell/command-resolution/windows-codex-msix-parsing'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { StructuredAgentCommand } from '../native-chat/agent-launch/structured-agent-command-resolution'
import { windowsInstallDirectoriesFromRegistry } from '../windows/windows-registered-install-directories'

const WORKBUDDY_APP_NAMES = ['WorkBuddy', 'WorkBuddy AI'] as const
// The Windows installers also name the Global folder without a space.
const WINDOWS_APP_FOLDERS = ['WorkBuddy', 'WorkBuddyAI', 'WorkBuddy AI'] as const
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
// The official installers register under their APP_GUID, CN then Global.
const NSIS_APP_GUIDS = [
  'BFD312E9-1019-4F57-9F44-F86246833B50',
  'C02C88CB-5DAE-4330-AEC1-572CFD048A59'
]
// Earlier Inno Setup installs, as WorkBuddy's own installer migration names them.
const LEGACY_INNO_UNINSTALL_KEYS = [
  '{BFD312E9-1019-4F57-9F44-F86246833B50}}_is1',
  '{61A882F2-969F-45BF-A652-FA5C6B03DE22}}_is1',
  '{B7353D0F-D01C-4EC3-96A9-5CEA88358454}}_is1',
  '{E5979B74-105C-46B5-AED6-599C029B689D}}_is1',
  '{C02C88CB-5DAE-4330-AEC1-572CFD048A59}}_is1',
  '{18AF0EC6-B33B-4BED-831D-E4E9BFE54B68}}_is1',
  '{7EBB3647-91AA-4E4C-997F-772694B654EB}}_is1',
  '{8ED48934-F2D2-44C7-899E-EA74E641D69C}}_is1'
]
const WINDOWS_REGISTRY_KEYS = [
  ...NSIS_APP_GUIDS.flatMap((guid) => [`Software\\${guid}`, `${WINDOWS_UNINSTALL_KEY}\\${guid}`]),
  ...LEGACY_INNO_UNINSTALL_KEYS.map((key) => `${WINDOWS_UNINSTALL_KEY}\\${key}`),
  ...WINDOWS_APP_FOLDERS.flatMap((folder) => [
    `Software\\${folder}`,
    `${WINDOWS_UNINSTALL_KEY}\\${folder}`
  ])
]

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
  const registered = windowsInstallDirectoriesFromRegistry(WINDOWS_REGISTRY_KEYS, {
    fallbackToDisplayIcon: true
  })
    .map((dir) => dir.trim())
    .filter((dir) => isLocalWindowsDrivePath(dir) && !/[;\0\r\n"]/.test(dir))
  const roots = [
    ...[join(localAppData, 'Programs'), localAppData, programFiles].flatMap((parent) =>
      WINDOWS_APP_FOLDERS.map((folder) => join(parent, folder))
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
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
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

function isWorkBuddyGlobalCommand(command: string): boolean {
  return /(?:^|\/)WorkBuddy ?AI(?:\.app)?(?:\/|$)|(?:^|\/)WorkBuddy ?AI(?:-app)?\.exe$/i.test(
    command.replaceAll('\\', '/')
  )
}

export function workBuddyDownloadUrl(command: string): string {
  return isWorkBuddyGlobalCommand(command)
    ? 'https://www.workbuddy.ai/'
    : 'https://www.workbuddy.cn/'
}

/** The bundled CLI script this launch runs: its canonical path and every spelling of it. */
async function findBundledScript(
  command: string,
  prefixArgs: readonly string[]
): Promise<{ script: string; spellings: string[] } | null> {
  const candidates = [command, ...prefixArgs.filter((arg) => !arg.startsWith('-'))]
  for (const [index, candidate] of candidates.entries()) {
    if (!isAbsolute(candidate) && !/[\\/]/.test(candidate)) {
      continue
    }
    const script = await realpath(candidate).catch(() => candidate)
    const hop = await readlink(candidate).then(
      (link) => resolve(dirname(candidate), link),
      () => candidate
    )
    const spellings = [script, hop, candidate]
    const host = index === 0 ? undefined : command
    if (spellings.some((path) => isWorkBuddyBundledCodebuddyCommand(path, host))) {
      return { script, spellings }
    }
  }
  return null
}

/** A value usable as one path segment. */
function pathSegment(value: unknown): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed.length > 0 && !trimmed.includes('..') && !/[\\/:\0]/.test(trimmed)
    ? trimmed
    : undefined
}

/** Where the app's `product.json` says it keeps its sign-in. */
async function readProductAuthNames(
  path: string
): Promise<{ dataFolderName?: string; authId?: string }> {
  const parsed: unknown = await readFile(path, 'utf8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => null)
  if (typeof parsed !== 'object' || parsed === null) {
    return {}
  }
  const authentication = 'authentication' in parsed ? parsed.authentication : undefined
  return {
    dataFolderName: pathSegment('dataFolderName' in parsed ? parsed.dataFolderName : undefined),
    authId: pathSegment(
      typeof authentication === 'object' && authentication !== null && 'id' in authentication
        ? authentication.id
        : undefined
    )
  }
}

/** Points the bundled CLI at the desktop app's sign-in file; alone it reads only the legacy one. */
export async function resolveWorkBuddyAuthEnv({
  command,
  prefixArgs,
  env,
  homePath
}: {
  command: string
  prefixArgs: readonly string[]
  env: Readonly<Record<string, string>>
  homePath?: string
}): Promise<Readonly<Record<string, string>> | undefined> {
  if (readEnvironmentVariable(env, 'CODEBUDDY_AUTH_FILE_PATH')?.trim()) {
    return undefined
  }
  const bundled = await findBundledScript(command, prefixArgs)
  if (!bundled) {
    return undefined
  }
  const product = await readProductAuthNames(join(dirname(bundled.script), '..', 'product.json'))
  const global = [command, ...bundled.spellings].some(isWorkBuddyGlobalCommand)
  const dataFolderName = product.dataFolderName ?? (global ? '.workbuddy-ai' : '.workbuddy')
  const authId = product.authId ?? (global ? 'workbuddy-desktop-ai' : 'workbuddy-desktop')
  const home =
    (process.platform === 'win32'
      ? readEnvironmentVariable(env, 'USERPROFILE')?.trim() ||
        readEnvironmentVariable(env, 'HOME')?.trim()
      : readEnvironmentVariable(env, 'HOME')?.trim()) ||
    homePath ||
    homedir()
  const configDir =
    readEnvironmentVariable(env, 'WORKBUDDY_CONFIG_DIR')?.trim() || join(home, dataFolderName)
  const primary = join(configDir, 'auth', `${authId}.info`)
  // The CLI honors only an absolute path.
  if (!isAbsolute(primary)) {
    return undefined
  }
  // WorkBuddy's own rule: a sign-out or migration marker also retires the legacy file.
  const found = await Promise.all(
    [primary, `${primary}.logged-out`, `${primary}.migrated`].map((path) =>
      allows(path, constants.F_OK)
    )
  )
  return found.includes(true) ? { CODEBUDDY_AUTH_FILE_PATH: primary } : undefined
}
