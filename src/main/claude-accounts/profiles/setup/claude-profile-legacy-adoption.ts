import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import {
  assertDistinctClaudeProfile,
  claudeProfilePathParts,
  defaultClaudeHomes,
  describeClaudeProfile,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'

import { ClaudeProfileSurfaceError } from '../claude-profile-report'

async function canonicalPath(file: string): Promise<string> {
  const resolved = resolve(file)
  try {
    return await realpath(resolved)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    const parent = dirname(resolved)
    return parent === resolved ? resolved : join(await canonicalPath(parent), basename(resolved))
  }
}

/** Migration runs on the main process before worker-based profile setup. */
async function assertClaudeProfileBoundaries(
  dataRoot: string,
  profilePath: string,
  userHome: string,
  userConfigDir?: string
): Promise<void> {
  let cursor = resolve(dataRoot)
  for (const part of claudeProfilePathParts(dataRoot, profilePath)) {
    cursor = join(cursor, part)
    if ((await lstatIfPresent(cursor))?.isSymbolicLink()) {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile path contains a link')
    }
  }
  const profile = await canonicalPath(profilePath)
  const homes = await Promise.all(defaultClaudeHomes(userHome, userConfigDir).map(canonicalPath))
  for (const home of homes) {
    assertDistinctClaudeProfile(profile, home)
  }
}

async function hasSignInEvidence(home: string): Promise<boolean> {
  if (await lstatIfPresent(join(home, '.credentials.json'))) {
    return true
  }
  for (const name of ['.config.json', '.claude.json', '.claude-custom-oauth.json']) {
    const path = join(home, name)
    const info = await lstatIfPresent(path)
    if (!info) {
      continue
    }
    if (!info.isFile()) {
      return true
    }
    const text = await readFile(path, 'utf8')
    let state: unknown
    try {
      state = JSON.parse(text)
    } catch {
      // A partially written file is not proof that the account is unsigned.
      return true
    }
    if (
      !state ||
      typeof state !== 'object' ||
      Array.isArray(state) ||
      ('oauthAccount' in state && state.oauthAccount != null)
    ) {
      return true
    }
  }
  return false
}

async function setAsideUnsignedProfile(current: ClaudeProfileDescriptor): Promise<boolean> {
  // This migration handles file-backed accounts. On macOS a profile can own a Keychain item.
  if (process.platform === 'darwin' || (await hasSignInEvidence(current.home))) {
    return false
  }
  const folder = dirname(current.home)
  const date = new Date().toISOString().replaceAll(':', '-')
  const archive = await mkdtemp(join(dirname(folder), `.${current.accountId}.unsigned-${date}-`))
  // Keep the whole profile. A nested directory keeps it outside the live profile scan.
  await renameFileWithWindowsRetryAsync(folder, join(archive, 'profile'))
  return true
}

export async function adoptLegacyClaudeProfiles(args: {
  accounts: readonly ClaudeManagedAccount[]
  dataRoot: string
  userHome: string
  userConfigDir?: string
  prepare: (profile: ClaudeProfileDescriptor) => Promise<unknown>
}): Promise<void> {
  const { dataRoot, userHome, userConfigDir } = args
  const target = { executionHostId: 'local', runtime: 'host' } as const
  const profiles: ClaudeProfileDescriptor[] = []
  for (const account of args.accounts) {
    if (!account.managedAuthPath || account.managedAuthRuntime === 'wsl') {
      continue
    }
    try {
      const legacy = describeClaudeProfile(dataRoot, account.id, target, 'legacy')
      if (
        resolve(account.managedAuthPath) !== legacy.home ||
        !(await lstatIfPresent(legacy.home))?.isDirectory()
      ) {
        continue
      }
      await assertClaudeProfileBoundaries(dataRoot, legacy.home, userHome, userConfigDir)
      const current = describeClaudeProfile(dataRoot, account.id, target)
      const currentInfo = await lstatIfPresent(current.home)
      if (currentInfo) {
        if (!currentInfo.isDirectory()) {
          continue
        }
        const login = await readClaudeFolderLoginAsync(
          await claudeStateFileAsync(legacy.home, userHome)
        )
        if (!login || !isSameClaudeLogin(account, login)) {
          continue
        }
        // The whole profile moves, so validate its parent within the profile root.
        await assertClaudeProfileBoundaries(
          dataRoot,
          dirname(current.home),
          userHome,
          userConfigDir
        )
        if (!(await setAsideUnsignedProfile(current))) {
          continue
        }
      }
      profiles.push(legacy)
    } catch (error) {
      console.warn(
        '[claude-profile] Could not prepare a saved legacy Claude account folder:',
        error
      )
    }
  }
  await Promise.all(profiles.map(args.prepare))
}
