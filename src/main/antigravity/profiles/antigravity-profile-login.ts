import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import { rename, rm } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  ANTIGRAVITY_VERSION_TIMEOUT_MS,
  parseAntigravityVersionOutput
} from '../../rate-limits/providers/antigravity/antigravity-usage-command'
import { savedAgyMinimum } from '../antigravity-cli-version'
import { privateLoginRow } from '../accounts/native-account-rewritten-login'
import type { AntigravityAccountStore } from '../accounts/native-account-store'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import { parseAntigravityNativeCredential } from '../credentials/native-credential-codec'
import type { AgyLoginFailureInfo as Failure } from '../login/antigravity-sign-in-failure'
import { scrubAgyOrcaHomeEnvironment } from '../orca-home/antigravity-agy-orca-home-environment'
import {
  profileCredential,
  publishProfileCredential,
  replaceProfileCredential
} from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'
import { seedAntigravityProfile } from './antigravity-profile-setup'

export type ProfileLogin = {
  userDataDir: string
  accountId?: string
  withVaultWrite: <T>(operation: (store: AntigravityAccountStore) => Promise<T>) => Promise<T>
}

type Launch = { command: string; prefixArgs?: readonly string[]; env: Record<string, string> }
type Login = (command: string, env: Launch['env'], dir: string) => Promise<Failure | null>

export async function runProfileLogin(
  profile: ProfileLogin,
  launch: Launch,
  signal: AbortSignal,
  login: Login,
  beginCommit: () => void
) {
  const { userDataDir, accountId, withVaultWrite } = profile
  const account =
    accountId === undefined
      ? undefined
      : await withVaultWrite(async (store) =>
          (await store.read()).accounts.find((row) => row.id === accountId)
        )
  if (accountId !== undefined && !account) {
    return { error: 'Antigravity account changed.' }
  }
  const env = { ...launch.env }
  scrubAgyOrcaHomeEnvironment(env, {})
  for (const key of Object.keys(env)) {
    if (/^(AGY_|GEMINI_|ANTIGRAVITY_)/i.test(key)) {
      delete env[key]
    }
  }
  const userHome = antigravityUserHome(env)
  const { dir, assertReserved, retired } = await paths.reserveAntigravityProfile(
    userDataDir,
    userHome
  )
  let promoted = false
  try {
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
    env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
    env.GEMINI_HOME = dir
    const version = parseAntigravityVersionOutput(
      await runProcess({
        program: launch.command,
        args: [...(launch.prefixArgs ?? []), '--version'],
        env,
        timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS,
        signal
      })
    )
    const unified = account && parseAntigravityNativeCredential(account.credentials).unified
    const minimum =
      unified && !hasReachedAppVersion(savedAgyMinimum(), ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
        ? ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION
        : savedAgyMinimum()
    if (!version) {
      countAgy('unreadable_version')
      return { error: 'Orca could not read the agy version. Check the configured command.' }
    }
    if (!hasReachedAppVersion(version, minimum)) {
      countAgy('old_cli')
      return { error: `Update agy to ${minimum} or newer to sign in.` }
    }
    const supportsUnified = hasReachedAppVersion(version, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)
    env.AGY_UNIFIED_LOGIN = supportsUnified && unified !== false ? '1' : 'false'
    const existing = async (id: string) =>
      (await lstatIfPresent(paths.antigravityProfileDir(userDataDir, id)))
        ? paths.requireAntigravityProfile(userDataDir, id, userHome)
        : undefined
    const prior = account && (await existing(account.id))
    await seedAntigravityProfile(dir, userHome, signal, assertReserved, prior)
    await assertReserved()
    signal.throwIfAborted()
    const failure = await login(launch.command, env, dir)
    if (failure) {
      return failure
    }
    await assertReserved()
    const staged = await profileCredential(dir)
    return await withVaultWrite(async (store) => {
      const vault = await store.read()
      const previous = vault.selectedAccountId
      const row = privateLoginRow(vault, staged.login, account)
      if (!row) {
        countAgy('identity_mismatch')
        return { error: 'Sign in with the original Antigravity account.' }
      }
      if (!account) {
        vault.selectedAccountId = row.id
        delete vault.pendingAutomaticSelection
        delete vault.pendingManualSelection
        delete vault.driftingAccountIds
      }
      const target = paths.antigravityProfileDir(userDataDir, row.id)
      await paths.withAntigravityProfileLock(target, () =>
        withFileTransactionLock(target, async () => {
          const folder = await existing(row.id)
          if (staged.login.unified && !supportsUnified) {
            throw new Error('Unexpected Antigravity login slot.')
          }
          await assertReserved()
          signal.throwIfAborted()
          beginCommit()
          const save = async () => {
            try {
              await store.write(vault)
            } catch (error) {
              const persisted = await store.read()
              const actual = persisted.accounts.find(({ id }) => id === row.id)
              if (actual?.credentials !== row.credentials || actual.updatedAt !== row.updatedAt) {
                countAgy('save')
                throw error
              }
            }
          }
          if (folder) {
            await replaceProfileCredential(staged, folder, save)
            return
          }
          await publishProfileCredential(staged)
          // A crash after this write leaves a saved row that first use can materialize.
          await save()
          await assertReserved()
          if (
            (await profileCredential(dir)).login.contents !== row.credentials ||
            (await lstatIfPresent(target))
          ) {
            throw new Error('Antigravity login changed.')
          }
          try {
            await rename(dir, target)
            promoted = true
          } catch (error) {
            if (await lstatIfPresent(target)) {
              throw error
            }
            // The vault is durable. First use will fill the missing folder.
          }
        })
      )
      if (account && account.id === row.id) {
        countAgy('repaired')
      }
      if (vault.selectedAccountId !== previous) {
        countAgy('selected')
      }
      return null
    })
  } finally {
    if (!promoted) {
      try {
        await assertReserved()
        await rename(dir, retired)
        await assertReserved(retired)
        await rm(retired, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        console.warn('[antigravity] Could not remove private sign-in staging directory.')
      }
    }
  }
}
