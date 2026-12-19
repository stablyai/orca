import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import type { AntigravityAccountSummary } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { profileCredential, publishProfileCredential } from './antigravity-profile-credential'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import type { AgyLoginFailureInfo } from '../antigravity-sign-in-failure'
import {
  resolveAntigravityLoginEmail,
  type AntigravityCredentialIdentity
} from '../native-credential-codec'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import {
  withAntigravityProfileLock,
  antigravityProfileDir,
  requireAntigravityProfile,
  reserveAntigravityProfile
} from './antigravity-profile-paths'
import { seedAntigravityProfile } from './antigravity-profile-setup'

type Identity = Pick<AntigravityAccountSummary, 'id' | 'displayName' | 'email' | 'subject'>
export type ManagedAntigravityAccount = Identity & {
  profileDir: string
  needsReauth: boolean
  updatedAt?: number
}

export function disconnectedAntigravityAccount(
  userDataDir: string,
  { id, displayName, email, subject }: Identity
): ManagedAntigravityAccount {
  return {
    id,
    displayName,
    email,
    subject,
    profileDir: antigravityProfileDir(userDataDir, id),
    needsReauth: true
  }
}

export type ProfileLogin = {
  userDataDir: string
  account?: ManagedAntigravityAccount
  read: (id: string) => Promise<ManagedAntigravityAccount | undefined>
  verifyIdentity: (
    accessToken: string,
    signal: AbortSignal
  ) => Promise<AntigravityCredentialIdentity | null>
  save: (
    account: ManagedAntigravityAccount,
    expected: ManagedAntigravityAccount | undefined
  ) => Promise<void>
}

type Launch = { command: string; prefixArgs?: readonly string[]; env: Record<string, string> }
type Login = (
  command: string,
  env: Record<string, string>,
  dir: string
) => Promise<AgyLoginFailureInfo | null>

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
  const target = antigravityProfileDir(userDataDir, id)
  return withAntigravityProfileLock(target, async () => {
    const env = { ...launch.env }
    scrubAgyOrcaHomeEnvironment(env, {})
    for (const key of Object.keys(env)) {
      if (/^(AGY_|GEMINI_|ANTIGRAVITY_)/i.test(key)) {
        delete env[key]
      }
    }
    const userHome = antigravityUserHome(env)
    const capability = await probeAgyIsolationCapability({
      command: launch.command,
      pathEnv: env.PATH,
      userHome,
      signal
    })
    if (capability.status !== 'supported' || launch.prefixArgs?.length) {
      throw new Error('This agy command cannot isolate sign-in.')
    }
    const prior =
      account && !account.needsReauth
        ? await requireAntigravityProfile(userDataDir, id, userHome)
        : undefined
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
    const live = prior ? await profileCredential(prior) : undefined
    const wasUnified = live?.login.unified
    const { dir, assertReserved } = await reserveAntigravityProfile(userDataDir, userHome)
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
      if (
        (grant.unified && !capability.supportsUnified) ||
        (prior && grant.unified !== wasUnified)
      ) {
        throw new Error('Unexpected Antigravity login slot.')
      }
      const subject = grant.identity?.subject ?? null
      const email = resolveAntigravityLoginEmail(grant)
      if (!subject && !email) {
        throw new Error('Could not identify the Antigravity login.')
      }
      if (account) {
        const verified = await profile.verifyIdentity(grant.accessToken, signal).catch(() => null)
        const active = live?.login.identity?.subject
        if (
          !verified ||
          !subject ||
          verified.subject !== subject ||
          (active && active !== subject) ||
          (!account.subject && !account.email) ||
          (account.subject && account.subject !== subject) ||
          (account.email && account.email.toLowerCase() !== email?.toLowerCase()) ||
          email?.toLowerCase() !== verified.email?.toLowerCase()
        ) {
          throw new Error('Sign in with the original Antigravity account.')
        }
      }
      const next = {
        id,
        displayName: account?.displayName,
        email,
        subject,
        profileDir: target,
        needsReauth: false
      }
      await checkTarget()
      await assertReserved()
      beginCommit()
      await publishProfileCredential(staged, live)
      if (!live) {
        await assertReserved()
        await checkTarget()
        await rename(dir, target)
        cleanup = target
        await assertReserved(target)
        if ((await profileCredential(target)).login.contents !== grant.contents) {
          throw new Error('Antigravity login changed.')
        }
      }
      if (!live || account?.subject !== subject) {
        try {
          await checkTarget(true)
          await save(next, account)
        } catch (error) {
          const persisted = await read(id).catch(() => null)
          if (!live && (persisted === null || persisted?.needsReauth === false)) {
            cleanup = undefined
          }
          if (
            !persisted ||
            !isDeepStrictEqual(
              { ...persisted, updatedAt: undefined },
              { ...next, updatedAt: undefined }
            )
          ) {
            throw error
          }
        }
      }
      if (!live) {
        cleanup = undefined
      }
      return null
    } finally {
      if (cleanup) {
        try {
          await assertReserved(cleanup)
          const retired = `${dir}.discard-${randomUUID()}`
          await rename(cleanup, retired)
          await assertReserved(retired)
          await rm(retired, { recursive: true, force: true, maxRetries: 3 })
        } catch {
          console.warn('[antigravity] Could not remove private sign-in staging directory.')
        }
      }
    }
  })
}
