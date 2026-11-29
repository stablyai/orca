import { access, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import {
  CLI_COMMAND_NAME,
  PRODUCT_APPLICATION_ID,
  PRODUCT_NAME
} from '../../shared/app-lifecycle/identity/product-identity'
import type { OrcaUninstallInstallKind } from '../../shared/uninstall/orca-uninstall-types'

export type OrcaInstallIdentity = {
  installKind: OrcaUninstallInstallKind
  appPath: string | null
  removeAppCommand: string | null
  /** Another Kairo build that runs the same ~/.kairo hook scripts. */
  otherOrcaBuildName: string | null
}

export type OrcaInstallIdentityInput = {
  platform: NodeJS.Platform
  isPackaged: boolean
  /** The running Kairo executable (Electron's `exe` path). */
  exePath: string
  homeDir: string
  env: NodeJS.ProcessEnv
  linuxPackageType: 'deb' | 'rpm' | null
  exists?: (path: string) => Promise<boolean>
  readText?: (path: string) => Promise<string | null>
  listDir?: (path: string) => Promise<string[]>
}

// Every channel ships the Kairo bundle id; see config/electron-builder.config.cjs.
const KAIRO_BUNDLE_ID = PRODUCT_APPLICATION_ID
// Cask token Kairo publishes; only a cask that exists is treated as this install's owner.
const KAIRO_CASKS = [CLI_COMMAND_NAME]
const CASKROOMS = ['/opt/homebrew/Caskroom', '/usr/local/Caskroom']
const LINUX_PACKAGE_NAME = CLI_COMMAND_NAME
const LINUX_PACKAGE_EXECUTABLES = [
  `/opt/${PRODUCT_NAME}/${CLI_COMMAND_NAME}`,
  `/opt/${CLI_COMMAND_NAME}/${CLI_COMMAND_NAME}`
]
const WINDOWS_EXECUTABLE_NAME = `${PRODUCT_NAME}.exe`

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function readTextOrNull(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

function listDirOrEmpty(path: string): Promise<string[]> {
  return readdir(path).catch(() => [])
}

function macBundleOf(exePath: string): string | null {
  const index = exePath.indexOf('.app/')
  return index === -1 ? null : exePath.slice(0, index + '.app'.length)
}

async function otherMacBuild(
  input: Required<OrcaInstallIdentityInput>,
  own: string | null
): Promise<string | null> {
  for (const dir of ['/Applications', join(input.homeDir, 'Applications')]) {
    for (const name of await input.listDir(dir)) {
      const bundle = posix.join(dir, name)
      if (!name.endsWith('.app') || bundle === own) {
        continue
      }
      const plist = await input.readText(posix.join(bundle, 'Contents', 'Info.plist'))
      if (plist?.includes(`<string>${KAIRO_BUNDLE_ID}</string>`)) {
        return basename(name, '.app')
      }
    }
  }
  return null
}

function windowsInstallDirs(env: NodeJS.ProcessEnv): string[] {
  return [
    env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', PRODUCT_NAME) : null,
    env.ProgramFiles ? win32.join(env.ProgramFiles, PRODUCT_NAME) : null
  ].filter((dir): dir is string => dir !== null)
}

// Mirrors config/nsis/orca-other-install-check.nsh: the other registration is the other install dir.
async function otherWindowsBuild(
  input: Required<OrcaInstallIdentityInput>,
  own: string | null
): Promise<string | null> {
  for (const dir of windowsInstallDirs(input.env)) {
    if (
      dir.toLowerCase() !== own?.toLowerCase() &&
      (await input.exists(win32.join(dir, WINDOWS_EXECUTABLE_NAME)))
    ) {
      return `Kairo in ${dir}`
    }
  }
  return null
}

async function homebrewCask(input: Required<OrcaInstallIdentityInput>): Promise<string | null> {
  for (const cask of KAIRO_CASKS) {
    for (const root of CASKROOMS) {
      if (await input.exists(posix.join(root, cask))) {
        return cask
      }
    }
  }
  return null
}

async function hasLinuxPackage(input: Required<OrcaInstallIdentityInput>): Promise<string | null> {
  for (const executable of LINUX_PACKAGE_EXECUTABLES) {
    if (await input.exists(executable)) {
      return `${PRODUCT_NAME} (system package)`
    }
  }
  return null
}

export async function resolveOrcaInstallIdentity(
  raw: OrcaInstallIdentityInput
): Promise<OrcaInstallIdentity> {
  const input: Required<OrcaInstallIdentityInput> = {
    exists: pathExists,
    readText: readTextOrNull,
    listDir: listDirOrEmpty,
    ...raw
  }
  const none = { removeAppCommand: null, otherOrcaBuildName: null }
  if (input.platform === 'darwin') {
    const appPath = input.isPackaged ? macBundleOf(input.exePath) : null
    const otherOrcaBuildName = await otherMacBuild(input, appPath)
    if (!appPath) {
      return { ...none, installKind: 'unknown', appPath: null, otherOrcaBuildName }
    }
    // A cask installs into /Applications; a copy elsewhere is the user's own.
    const cask = dirname(appPath) === '/Applications' ? await homebrewCask(input) : null
    return cask
      ? {
          installKind: 'mac-homebrew',
          appPath,
          removeAppCommand: `brew uninstall --cask ${cask}`,
          otherOrcaBuildName
        }
      : { ...none, installKind: 'mac-app', appPath, otherOrcaBuildName }
  }
  if (input.platform === 'win32') {
    const appPath = input.isPackaged ? win32.dirname(input.exePath) : null
    return {
      ...none,
      installKind: appPath ? 'windows-installer' : 'unknown',
      appPath,
      otherOrcaBuildName: await otherWindowsBuild(input, appPath)
    }
  }
  if (input.platform === 'linux') {
    const appImage = input.isPackaged ? input.env.APPIMAGE?.trim() || null : null
    if (appImage) {
      return {
        ...none,
        installKind: 'linux-appimage',
        appPath: appImage,
        otherOrcaBuildName: await hasLinuxPackage(input)
      }
    }
    if (input.isPackaged && input.linuxPackageType) {
      const manager = input.linuxPackageType === 'deb' ? 'apt' : 'dnf'
      return {
        installKind: 'linux-package',
        appPath: dirname(input.exePath),
        removeAppCommand: `sudo ${manager} remove ${LINUX_PACKAGE_NAME}`,
        otherOrcaBuildName: null
      }
    }
    return {
      ...none,
      installKind: 'unknown',
      appPath: null,
      otherOrcaBuildName: input.isPackaged ? null : await hasLinuxPackage(input)
    }
  }
  return { ...none, installKind: 'unknown', appPath: null }
}

/** NSIS writes `Uninstall <product>.exe` beside the app. */
export async function findWindowsUninstaller(
  installDir: string,
  listDir: (path: string) => Promise<string[]> = listDirOrEmpty
): Promise<string | null> {
  const file = (await listDir(installDir)).find((name) => /^Uninstall .+\.exe$/i.test(name))
  return file ? win32.join(installDir, file) : null
}
