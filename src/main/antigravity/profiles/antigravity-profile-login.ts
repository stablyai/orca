import { AGY_FILE_STORAGE } from './agy-file-storage'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { withProfileLock, withCredentialLock } from './antigravity-profile-lock'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { createHash, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { rename, rm } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import type { AntigravityAccountSummary } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  profileCredential,
  publishProfileCredential,
  readProfileCredential
} from './antigravity-profile-credential'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import type { AgyLoginFailureInfo as Failure } from '../antigravity-sign-in-failure'
import {
  resolveAntigravityLoginEmail,
  type AntigravityCredentialIdentity as Verified
} from '../native-credential-codec'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import { assertAgyIsolationSupported, assertAgyUnifiedSupported } from './agy-isolation-errors'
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

export class ProfilePublicationError extends Error {}
const digest = (contents: string) => createHash('sha256').update(contents).digest('hex')

export type ProfileLogin = {
  userDataDir: string
  inactive?: boolean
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
    const action = account ? 'sign in' : 'add accounts'
    const capability = await probeAgyIsolationCapability({ command, pathEnv, userHome, signal })
    assertAgyIsolationSupported(capability, action, {
      hasPrefixArgs: Boolean(launch.prefixArgs?.length)
    })
    const prior =
      account && (!account.needsReauth || (await lstatIfPresent(target)))
        ? await paths.requireAntigravityProfile(userDataDir, id, userHome)
        : undefined
    if (prior && account?.needsReauth && !(await paths.pendingCommit(prior, id))) {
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
    const live = prior ? await readProfileCredential(prior, true) : undefined
    const wasUnified = live?.unified
    const reservation = await paths.reserveAntigravityProfile(userDataDir, userHome)
    const { dir, assertReserved, retired } = reservation
    let cleanup: string | undefined = dir
    try {
      await seedAntigravityProfile(dir, userHome, signal, assertReserved, prior)
      assertAgyUnifiedSupported(capability, Boolean(wasUnified), action)
      Object.assign(env, AGY_FILE_STORAGE)
      env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
      env.GEMINI_HOME = dir
      if (!capability.supportsUnified || wasUnified === false) {
        env.AGY_UNIFIED_LOGIN = 'false'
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
      const active = live?.login?.identity?.subject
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
      const commit = async () => {
        await checkTarget()
        await assertReserved()
        await live?.assertCurrent()
        beginCommit()
        const previous = await paths.pendingCommit(prior ?? dir, id)
        const marker = paths.pendingPath(prior ?? dir)
        const pending = paths.pendingPath(target)
        const writeMarker = (p: string, body: string) =>
          writeFileDurable(durableWriteTempPath(p), p, body, 0o600)
        const payload = JSON.stringify({
          accountId: id,
          mode: account ? 'reauth' : 'add',
          stagedGrantDigest: digest(grant.contents),
          previousGrantDigest: live?.login && digest(live.login.contents)
        })
        await writeMarker(marker, payload)
        const restoreMarker = () => (previous ? writeMarker(pending, previous) : rm(pending))
        try {
          await publishProfileCredential(staged, live)
        } catch (error) {
          if (live) {
            await live.assertCurrent()
            await restoreMarker()
          }
          throw error
        }
        if (!live) {
          await assertReserved()
          await checkTarget()
          await rename(dir, target)
          cleanup = undefined
        }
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
          if (error instanceof ProfilePublicationError) {
            await rm(pending)
            throw error
          }
          // An unreadable commit leaves the marker and grant together for recovery.
          const persisted = await read(id).catch(() => {
            throw error
          })
          if (isDeepStrictEqual(account, persisted)) {
            if (!live) {
              await assertReserved(target)
              await rename(target, retired)
              cleanup = retired
            } else {
              const current = await profileCredential(target)
              if (current.login.contents === grant.contents) {
                await live.assertLocation()
                await current.assertCurrent()
                await (live.login
                  ? publishProfileCredential({ ...current, login: live.login }, current)
                  : rm(current.path))
                await restoreMarker()
              }
            }
          }
          throw error
        }
        await rm(pending)
        if (agyProfileRoutingEnabled()) {
          const { profileHooks } = await import('../hook-service.js')
          await profileHooks.afterLogin(userDataDir, target).catch((error: unknown) => {
            console.warn('[antigravity] Could not reconcile profile hooks:', error)
          })
        }
        return null
      }
      return await withProfileLock(dirname(target), target, () =>
        prior ? withCredentialLock(prior, commit) : commit()
      )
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
