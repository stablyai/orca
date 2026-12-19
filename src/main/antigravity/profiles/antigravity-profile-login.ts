import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AntigravityAccountSummary } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import type { AgyLoginFailureInfo } from '../antigravity-sign-in-failure'
import {
  parseAntigravityNativeCredential,
  resolveAntigravityLoginEmail
} from '../native-credential-codec'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot
} from '../native-credential-slot'
import { probeAgyIsolationCapability } from './agy-isolation-capability'
import {
  antigravityProfileAppDataDir,
  antigravityProfileDir,
  ensureAntigravityProfileDir,
  requireAntigravityProfile,
  reserveAntigravityProfile
} from './antigravity-profile-paths'
import { seedAntigravityProfile } from './antigravity-profile-setup'

type Identity = Pick<AntigravityAccountSummary, 'id' | 'displayName' | 'email' | 'subject'>
export type ManagedAntigravityAccount = Identity & { profileDir: string; needsReauth: boolean }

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
  save: (account: ManagedAntigravityAccount) => Promise<void>
}

const queues = new Map<string, Promise<void>>()

async function privateFile(path: string) {
  const file = await lstatIfPresent(path)
  if (
    file &&
    (!file.isFile() ||
      file.nlink !== 1n ||
      (process.platform !== 'win32' && Number(file.uid) !== process.getuid?.()))
  ) {
    throw new Error('Unsafe Antigravity login file')
  }
  return file
}

async function unifiedSlot(dir: string) {
  return Boolean(
    await privateFile(join(antigravityProfileAppDataDir(dir), ANTIGRAVITY_UNIFIED_SESSION_FILE))
  )
}

async function verifyLogin(appDataDir: string, unified: boolean, account?: Identity) {
  const name = antigravityTokenFileForSlot(unified ? 'unified' : 'legacy')
  const path = join(appDataDir, name)
  const entry = await privateFile(path)
  const bytes = entry && (await readBoundedUserFile(path, entry))
  if (!bytes) {
    throw new Error('Antigravity did not save a private login.')
  }
  const login = parseAntigravityNativeCredential(bytes.toString())
  const subject = login.identity?.subject ?? null
  const email = resolveAntigravityLoginEmail(login)
  if (login.unified !== unified || (!subject && !email)) {
    throw new Error('Could not identify the Antigravity login.')
  }
  if (
    account &&
    ((!account.subject && !account.email) ||
      (account.subject && account.subject !== subject) ||
      (account.email && account.email.toLowerCase() !== email?.toLowerCase()))
  ) {
    throw new Error('Sign in with the original Antigravity account.')
  }
  return { name, path, subject, email }
}

type Launch = { command: string; prefixArgs?: readonly string[]; env: Record<string, string> }
type Login = (
  command: string,
  env: Record<string, string>,
  dir: string
) => Promise<AgyLoginFailureInfo | null>

export function runProfileLogin(
  { userDataDir, account, save }: ProfileLogin,
  launch: Launch,
  signal: AbortSignal,
  login: Login,
  beginCommit: () => void
) {
  const id = account?.id ?? randomUUID()
  const target = antigravityProfileDir(userDataDir, id)
  return runKeyedSerializedOperation(queues, target, async () => {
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
      signal
    })
    if (capability.status !== 'supported' || launch.prefixArgs?.length) {
      throw new Error('This agy command cannot isolate sign-in.')
    }
    const prior =
      account && !account.needsReauth
        ? await requireAntigravityProfile(userDataDir, id, userHome)
        : undefined
    const stageId = prior ? randomUUID() : id
    const { dir, assertReserved } = await reserveAntigravityProfile(userDataDir, stageId, userHome)
    let retain = false
    try {
      const { appDataDir } = await ensureAntigravityProfileDir(userDataDir, stageId, { userHome })
      await seedAntigravityProfile(dir, userHome, signal, prior)
      const wasUnified = prior && (await unifiedSlot(prior))
      if (wasUnified && !capability.supportsUnified) {
        throw new Error('Update agy to sign in again.')
      }
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
      env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
      env.GEMINI_HOME = dir
      if (!capability.supportsUnified || wasUnified === false) {
        env.AGY_UNIFIED_LOGIN = 'false'
      }
      signal.throwIfAborted()
      const failure = await login(capability.binaryPath, env, dir)
      if (failure) {
        return failure
      }
      await assertReserved()
      await requireAntigravityProfile(userDataDir, stageId, userHome)
      const unified = await unifiedSlot(dir)
      if ((unified && !capability.supportsUnified) || (prior && unified !== wasUnified)) {
        throw new Error('Unexpected Antigravity login slot.')
      }
      const { name, path, subject, email } = await verifyLogin(appDataDir, unified, account)
      if (prior) {
        await requireAntigravityProfile(userDataDir, id, userHome)
        const destination = join(antigravityProfileAppDataDir(prior), name)
        await privateFile(destination)
        beginCommit()
        await rename(path, destination)
      } else {
        beginCommit()
        await save({
          id,
          displayName: account?.displayName,
          email,
          subject,
          profileDir: dir,
          needsReauth: false
        })
        retain = true
      }
      return null
    } finally {
      if (!retain) {
        await assertReserved()
        await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  })
}
