import { constants } from 'node:fs'
import { posix as path } from 'node:path'
import type {
  AppLaunchAtLoginState,
  AppLaunchAtLoginUpdate
} from '../../../shared/app-lifecycle/launch/launch-at-login-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { LaunchAtLoginEnvironment } from './app-launch-at-login'
import {
  buildLinuxAutostartDesktopEntry,
  parseLinuxAutostartDesktopEntry,
  resolveLinuxAutostartDesktopFilePath,
  resolveLinuxAutostartExecPath,
  resolveLinuxSystemAutostartDesktopFilePaths
} from './linux-autostart-desktop-entry'

const updates = new Map<string, Promise<void>>()

function hasErrnoCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  )
}

async function readFirstEntry(
  filenames: readonly string[],
  environment: LaunchAtLoginEnvironment
): Promise<string | null> {
  for (const filename of filenames) {
    try {
      return await environment.fs.readFile(filename, 'utf8')
    } catch (error) {
      if (!hasErrnoCode(error, 'ENOENT')) {
        throw error
      }
    }
  }
  return null
}

async function isEligibleExecutable(
  executable: string,
  environment: LaunchAtLoginEnvironment
): Promise<boolean> {
  const candidates = path.isAbsolute(executable)
    ? [executable]
    : executable.includes('/')
      ? []
      : (environment.env.PATH?.split(':') ?? []).map((dir) => path.resolve(dir, executable))
  for (const candidate of candidates) {
    try {
      await environment.fs.access(candidate, constants.X_OK)
      if ((await environment.fs.stat(candidate)).isFile()) {
        return true
      }
    } catch (error) {
      if (!hasErrnoCode(error, 'ENOENT', 'ENOTDIR', 'EACCES')) {
        throw error
      }
    }
  }
  return false
}

export async function getLinuxLaunchAtLoginState(
  environment: LaunchAtLoginEnvironment
): Promise<AppLaunchAtLoginState> {
  const content = await readFirstEntry(
    [
      resolveLinuxAutostartDesktopFilePath(environment.env, environment.homedir),
      ...resolveLinuxSystemAutostartDesktopFilePaths(environment.env)
    ],
    environment
  )
  const parsed = content === null ? null : parseLinuxAutostartDesktopEntry(content)
  const openAtLogin = Boolean(
    parsed?.openAtLogin &&
    (!parsed.tryExec || (await isEligibleExecutable(parsed.tryExec, environment)))
  )
  return {
    supported: true,
    canModify: true,
    unavailableReason: null,
    openAtLogin,
    startMinimized: openAtLogin && Boolean(parsed?.startMinimized)
  }
}

async function writeEntry(
  filename: string,
  content: string,
  environment: LaunchAtLoginEnvironment
): Promise<void> {
  const dir = path.dirname(filename)
  await environment.fs.mkdir(dir, { recursive: true })
  const temporary = path.join(
    dir,
    `.${path.basename(filename)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  try {
    await environment.fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o644 })
    await environment.fs.rename(temporary, filename)
  } finally {
    await environment.fs.rm(temporary, { force: true })
  }
}

export function setLinuxLaunchAtLoginState(
  update: AppLaunchAtLoginUpdate,
  environment: LaunchAtLoginEnvironment
): Promise<AppLaunchAtLoginState> {
  const filename = resolveLinuxAutostartDesktopFilePath(environment.env, environment.homedir)
  return runKeyedSerializedOperation(updates, filename, async () => {
    if (update.openAtLogin) {
      await writeEntry(
        filename,
        buildLinuxAutostartDesktopEntry(
          resolveLinuxAutostartExecPath(environment.env, environment.execPath),
          update.startMinimized
        ),
        environment
      )
    } else {
      const systemEntry = await readFirstEntry(
        resolveLinuxSystemAutostartDesktopFilePaths(environment.env),
        environment
      )
      await (systemEntry !== null
        ? writeEntry(
            filename,
            '[Desktop Entry]\nType=Application\nName=Orca\nHidden=true\n',
            environment
          )
        : environment.fs.rm(filename, { force: true }))
    }
    return getLinuxLaunchAtLoginState(environment)
  })
}
