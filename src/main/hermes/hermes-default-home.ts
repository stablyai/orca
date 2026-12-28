import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'

const LOCAL_APP_DATA_MAX_LENGTH = 32_768

export type DefaultHermesHomeInput = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  directoryExists?: (candidate: string) => boolean
}

function usableLocalAppData(value: string | undefined): string | null {
  const candidate = value?.trim()
  if (
    !candidate ||
    candidate.length > LOCAL_APP_DATA_MAX_LENGTH ||
    candidate.includes('\0') ||
    !isAbsolute(candidate)
  ) {
    return null
  }
  return resolve(candidate)
}

function isExistingDirectory(candidate: string): boolean {
  return statSync(candidate, { throwIfNoEntry: false })?.isDirectory() === true
}

function defaultHermesHomeCandidates(input: Omit<DefaultHermesHomeInput, 'directoryExists'>): {
  dotfolderHome: string
  localAppDataHome: string | null
} {
  const dotfolderHome = join(input.homeDir ?? homedir(), '.hermes')
  const platform = input.platform ?? process.platform
  const localAppData =
    platform === 'win32'
      ? usableLocalAppData(
          readEnvironmentVariable(input.env ?? process.env, 'LOCALAPPDATA', platform)
        )
      : null
  return { dotfolderHome, localAppDataHome: localAppData && join(localAppData, 'hermes') }
}

/**
 * The Hermes home when `HERMES_HOME` is unset. Windows installs land in
 * `%LOCALAPPDATA%\hermes`, not a dotfolder in the user profile. The dotfolder
 * still wins on Windows when it exists and the LOCALAPPDATA tree does not,
 * which is the pre-LOCALAPPDATA install Hermes Desktop keeps honouring.
 */
export function resolveDefaultHermesHome(input: DefaultHermesHomeInput = {}): string {
  const { dotfolderHome, localAppDataHome } = defaultHermesHomeCandidates(input)
  const directoryExists = input.directoryExists ?? isExistingDirectory
  return !localAppDataHome || (!directoryExists(localAppDataHome) && directoryExists(dotfolderHome))
    ? dotfolderHome
    : localAppDataHome
}

export type DefaultHermesHomeAsyncInput = Omit<DefaultHermesHomeInput, 'directoryExists'> & {
  directoryExists: (candidate: string) => Promise<boolean>
}

/** {@link resolveDefaultHermesHome} for callers that must not block on the filesystem. */
export async function resolveDefaultHermesHomeAsync(
  input: DefaultHermesHomeAsyncInput
): Promise<string> {
  const { dotfolderHome, localAppDataHome } = defaultHermesHomeCandidates(input)
  return !localAppDataHome ||
    (!(await input.directoryExists(localAppDataHome)) &&
      (await input.directoryExists(dotfolderHome)))
    ? dotfolderHome
    : localAppDataHome
}

export function getHermesHome(env: NodeJS.ProcessEnv = process.env, homeDir?: string): string {
  const explicit = readEnvironmentVariable(env, 'HERMES_HOME')?.trim()
  return explicit ? explicit : resolveDefaultHermesHome({ env, homeDir })
}

export async function getHermesHomeAsync(): Promise<string> {
  const explicit = readEnvironmentVariable(process.env, 'HERMES_HOME')?.trim()
  return (
    explicit ||
    resolveDefaultHermesHomeAsync({
      directoryExists: async (candidate) => {
        try {
          return (await stat(candidate)).isDirectory()
        } catch (error) {
          if (isFileMissing(error)) {
            return false
          }
          throw error
        }
      }
    })
  )
}

export { resolveHermesActiveProfileHome } from '#shared/hermes/hermes-active-profile-home'
