import { defaultAgyUnifiedLogin } from '../credentials/native-credential-slot'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rename, rm, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import type { AntigravityAccountSummary } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { profileCredential, publishProfileCredential } from './antigravity-profile-credential'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { scrubAgyOrcaHomeEnvironment } from '../orca-home/antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import type { AgyLoginFailureInfo as Failure } from '../login/antigravity-sign-in-failure'
import {
  resolveAntigravityLoginEmail,
  type AntigravityCredentialIdentity as Verified
} from '../credentials/native-credential-codec'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import * as paths from './antigravity-profile-paths'
import { seedAntigravityProfile } from './antigravity-profile-setup'

type Identity = Pick<AntigravityAccountSummary, 'id' | 'displayName' | 'email' | 'subject'>
export type { Account as ManagedAntigravityAccount }
type Account = Identity & { profileDir: string; needsReauth: boolean; updatedAt?: number }

export function disconnectedAntigravityAccount(
  userDataDir: string,
  { id, displayName, email, subject }: Identity
): Account {
  const profileDir = paths.antigravityProfileDir(userDataDir, id)
  return { id, displayName, email, subject, profileDir, needsReauth: true }
}

// Row writers share withFileTransactionLock(profileDir). Save runs inside that lock.
export type ProfileLogin = {
  userDataDir: string
  account?: Account
  read: (id: string) => Promise<Account | undefined>
  verifyIdentity: (accessToken: string, signal: AbortSignal) => Promise<Verified | null>
  save: (account: Account, expected: Account | undefined) => Promise<void>
}

type Launch = { command: string; prefixArgs?: readonly string[]; env: Record<string, string> }
type Login = (command: string, env: Launch['env'], dir: string) => Promise<Failure | null>

export function runProfileLogin(
  profile: ProfileLogin,
  launch: Launch,
  signal: AbortSignal,
  login: Login,
  beginCommit: () => void
) {
  const { userDataDir, read, save } = profile
  const account = profile.account && { ...profile.account }
  const id = account?.id ?? randomUUID()
  const target = paths.antigravityProfileDir(userDataDir, id)
  return paths.withAntigravityProfileLock(target, async () => {
    const env = { ...launch.env }
    scrubAgyOrcaHomeEnvironment(env, {})
    for (const key of Object.keys(env)) {
      if (/^(AGY_|GEMINI_|ANTIGRAVITY_)/i.test(key)) {
        delete env[key]
      }
    }
    const userHome = antigravityUserHome(env)
    const { command } = launch
    const pathEnv = env.PATH
    const capability = await probeAgyIsolationCapability({ command, pathEnv, userHome, signal })
    if (capability.status !== 'supported' || launch.prefixArgs?.length) {
      throw new Error('This agy command cannot isolate sign-in.')
    }
    const prior =
      account && (!account.needsReauth || (await lstatIfPresent(target)))
        ? await paths.requireAntigravityProfile(userDataDir, id, userHome)
        : undefined
    if (prior && account?.needsReauth && !(await paths.hasPendingCommit(prior, id))) {
      throw new Error('Occupied Antigravity profile.')
    }
    const checkTarget = async (promoted = false) => {
      if (
        (account && account.profileDir !== target) ||
        !isDeepStrictEqual(await read(id), account) ||
        (!promoted && !prior && (await lstatIfPresent(target)))
      ) {
        throw new Error('Antigravity account changed.')
      }
    }
    await checkTarget()
    const live = prior ? await profileCredential(prior, true) : undefined
    const wasUnified = live?.login.unified
    const reservation = await paths.reserveAntigravityProfile(userDataDir, userHome)
    const { dir, assertReserved, retired } = reservation
    let cleanup: string | undefined = dir
    try {
      await seedAntigravityProfile(dir, userHome, signal, assertReserved, prior)
      if (wasUnified && !capability.supportsUnified) {
        throw new Error('Update agy to sign in again.')
      }
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
      env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
      env.GEMINI_HOME = dir
      if (!capability.supportsUnified || wasUnified === false) {
        env.AGY_UNIFIED_LOGIN = 'false'
      } else {
        defaultAgyUnifiedLogin(env)
      }
      await assertReserved()
      signal.throwIfAborted()
      const failure = await login(capability.binaryPath, env, dir)
      if (failure) {
        return failure
      }
      await assertReserved()
      const staged = await profileCredential(dir)
      const { login: grant } = staged
      const { unified } = grant
      if ((unified && !capability.supportsUnified) || (prior && unified !== wasUnified)) {
        throw new Error('Unexpected Antigravity login slot.')
      }
      const subject = grant.identity?.subject ?? null
      const email = resolveAntigravityLoginEmail(grant)
      const verified = await profile.verifyIdentity(grant.accessToken, signal)
      const active = live?.login.identity?.subject
      if (
        !subject ||
        verified?.subject !== subject ||
        (active && active !== subject) ||
        (account && !account.subject && !account.email) ||
        (account?.subject && account.subject !== subject) ||
        (account?.email && account.email.toLowerCase() !== email?.toLowerCase()) ||
        email?.toLowerCase() !== verified.email?.toLowerCase()
      ) {
        throw new Error('Sign in with the original Antigravity account.')
      }
      const displayName = account?.displayName
      const next = { id, displayName, email, subject, profileDir: target, needsReauth: false }
      await assertReserved()
      return await withFileTransactionLock(target, async () => {
        await checkTarget()
        beginCommit()
        const pending = '.orca-pending-commit.json'
        await publishProfileCredential(staged, live)
        if (!live) {
          await assertReserved()
          await checkTarget()
          if (account) {
            const marker = JSON.stringify({ accountId: id })
            await writeFile(join(dir, pending), marker, { mode: 0o600, flag: 'wx' })
          }
          await rename(dir, target)
          cleanup = undefined
        }
        if (!live || account?.needsReauth || !account?.subject) {
          try {
            if (!live) {
              await assertReserved(target)
              if ((await profileCredential(target)).login.contents !== grant.contents) {
                throw new Error('Antigravity login changed.')
              }
            }
            await checkTarget(true)
            await save(next, account)
          } catch (error) {
            const persisted = await read(id).catch(() => null)
            const actual = { ...persisted, updatedAt: undefined }
            if (!persisted || !isDeepStrictEqual(actual, { ...next, updatedAt: undefined })) {
              if (!live && persisted !== null && persisted?.needsReauth !== false) {
                await assertReserved(target)
                await rename(target, retired)
                cleanup = retired
              } else if (live && !account?.needsReauth && isDeepStrictEqual(persisted, account)) {
                const current = await profileCredential(target)
                if (current.login.contents === grant.contents) {
                  await live.assertLocation()
                  await publishProfileCredential({ ...current, login: live.login }, current)
                }
              }
              throw error
            }
          }
          if (account?.needsReauth) {
            await rm(join(target, pending)).catch(() =>
              console.warn('[antigravity] Pending marker cleanup failed.')
            )
          }
        }
        return null
      })
    } finally {
      if (cleanup) {
        try {
          if (cleanup === dir) {
            await assertReserved()
            await rename(dir, retired)
          }
          await assertReserved(retired)
          await rm(retired, { recursive: true, force: true, maxRetries: 3 })
        } catch {
          console.warn('[antigravity] Could not remove private sign-in staging directory.')
        }
      }
    }
  })
}
