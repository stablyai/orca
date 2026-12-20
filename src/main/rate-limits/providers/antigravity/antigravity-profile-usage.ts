import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  profileAccounts,
  profileGrant,
  selectedRow,
  type ProfileAccounts
} from '../../../antigravity/profiles/antigravity-profile-accounts'
import { profileCredential } from '../../../antigravity/profiles/antigravity-profile-credential'
import { probeAgyIsolationCapability } from '../../../antigravity/profiles/agy-isolation-capability'
import * as paths from '../../../antigravity/profiles/antigravity-profile-paths'
import { isSameAntigravityLogin } from '../../../antigravity/native-account-usage-schema'
import { scrubAgyOrcaHomeEnvironment } from '../../../antigravity/antigravity-agy-orca-home-environment'
import {
  antigravityUsageArgsForVersion,
  ANTIGRAVITY_USAGE_TIMEOUT_MS
} from './antigravity-usage-command'
import type {
  HostAntigravityRunner,
  AntigravityVersionProbeResult
} from './antigravity-usage-host-program'

const pending = new Map<string, Promise<AntigravityVersionProbeResult>>()
export async function readManagedLogin(state: ProfileAccounts, id: string, userHome = homedir()) {
  const row = state.accounts.find((a) => a.id === id)
  if (!row || row.needsReauth) {
    throw new Error('Sign in again to read Antigravity usage.')
  }
  const dir = await paths.requireAntigravityProfile(getProfileUserDataPath(), id, userHome)
  const credential = await profileCredential(dir)
  const { login } = credential
  if (
    (login.identity && login.identity.subject !== row.subject) ||
    login.authMethod !== row.authMethod ||
    (!login.identity && (!row.grant || profileGrant(login.refreshToken) !== row.grant)) ||
    !['', 'consumer', 'business', 'oauth-personal', 'oauth-business'].includes(login.authMethod)
  ) {
    throw new Error('Antigravity profile login changed.')
  }
  return credential
}

export async function profileUsage(
  runner: HostAntigravityRunner,
  signal?: AbortSignal,
  inactive?: { id: string; revision: string }
) {
  const store = profileAccounts()
  const state = await store.read()
  const id = inactive?.id ?? state.selectedAccountId
  if (!id) {
    return null
  }
  const dir = paths.antigravityProfileDir(getProfileUserDataPath(), id)
  const key = JSON.stringify([dir, state.revision])
  function check(current: ProfileAccounts) {
    signal?.throwIfAborted()
    if (
      current.revision !== state.revision ||
      (inactive && (inactive.revision !== current.revision || selectedRow(current)?.id === id))
    ) {
      throw new Error('Antigravity selection changed.')
    }
  }
  check(state)
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const operation = paths
    .withAntigravityProfileLock(dir, async () => {
      if (!runner.program) {
        throw new Error('Missing agy program.')
      }
      const capability = await probeAgyIsolationCapability({
        command: runner.program,
        userHome: runner.homePath,
        signal
      })
      if (
        capability.status !== 'supported' ||
        capability.binaryPath !== (await realpath(runner.program))
      ) {
        throw new Error('Cannot isolate Antigravity usage.')
      }
      const before = await readManagedLogin(state, id, runner.homePath)
      const { unified } = before.login
      if (unified && !capability.supportsUnified) {
        throw new Error('Update agy to read this login.')
      }
      const env: Record<string, string> = {}
      for (const [name, value] of Object.entries(runner.env)) {
        if (value !== undefined && !/^(AGY_|GEMINI_|ANTIGRAVITY_|JETSKI_|BROWSER$)/i.test(name)) {
          env[name] = value
        }
      }
      scrubAgyOrcaHomeEnvironment(env, {})
      Object.assign(env, {
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
        AGY_UNIFIED_LOGIN: String(unified),
        GEMINI_HOME: dir
      })
      check(await store.read())
      await before.assertCurrent()
      const args = [
        '--gemini_dir',
        dir,
        '--app_data_dir',
        paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
        ...antigravityUsageArgsForVersion(capability.version)
      ]
      const result = await runner.run(args, ANTIGRAVITY_USAGE_TIMEOUT_MS, { env })
      await before.assertLocation()
      const after = await readManagedLogin(state, id, runner.homePath)
      check(await store.read())
      if (!isSameAntigravityLogin(before.login, after.login)) {
        throw new Error('Antigravity login changed.')
      }
      return result
    })
    .finally(() => pending.delete(key))
  pending.set(key, operation)
  return operation
}
