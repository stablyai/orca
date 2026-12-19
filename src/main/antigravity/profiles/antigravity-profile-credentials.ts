import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import { readAntigravityCredentialFile } from '../native-file-credentials'
import {
  AntigravityProfilePathError,
  antigravityProfileAppDataDir,
  antigravityProfileDir,
  assertContainedNonSymlinkPath,
  ensureAntigravityProfileDir as ensureDir,
  readRegularNoFollowBounded
} from './antigravity-profile-paths'

const MAX_CREDENTIAL_BYTES = 64 * 1024
const profileCredLocks = new Map<string, Promise<unknown>>()

export type ProfileCredentialInput = {
  userDataDir: string
  accountId: string
  userHome?: string
  parseCredential?: typeof parseAntigravityNativeCredential
}

export type ManagedProfileCredentialState =
  | {
      kind: 'complete' | 'recover-unified-flag' | 'recover-legacy-stray-flag'
      slot: slots.AntigravityCredentialSlot
    }
  | { kind: 'absent' }

const assertRegularOrAbsent = async (p: string) => {
  const e = await lstatIfPresent(p)
  if (e && (e.isSymbolicLink() || !e.isFile())) {
    throw new AntigravityProfilePathError(`Refusing non-regular credential target: ${p}`)
  }
  return e
}

async function assertValidSlotToken(
  tokenPath: string,
  slot: slots.AntigravityCredentialSlot,
  parse: typeof parseAntigravityNativeCredential
) {
  const raw = await readRegularNoFollowBounded(tokenPath, MAX_CREDENTIAL_BYTES)
  const text = raw.toString('utf8')
  if (!text.trim()) {
    throw new Error(`Missing or empty ${slot} credential token: ${tokenPath}`)
  }
  const parsed = parse(text)
  if (slots.antigravityCredentialSlotOf(parsed) !== slot) {
    throw new Error(`Credential token at ${tokenPath} does not match ${slot} slot`)
  }
}

function withProfileCredLock<T>(profileDir: string, fn: () => Promise<T>): Promise<T> {
  const key =
    process.platform === 'win32' || process.platform === 'darwin'
      ? profileDir.toLowerCase()
      : profileDir
  const prev = profileCredLocks.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(fn)
  profileCredLocks.set(key, next)
  const release = () => {
    if (profileCredLocks.get(key) === next) {
      profileCredLocks.delete(key)
    }
  }
  next.then(release, release)
  return next
}

async function inspectAppDataState(
  appDataDir: string,
  parse: typeof parseAntigravityNativeCredential
): Promise<{ state: ManagedProfileCredentialState; present: Set<string> }> {
  const paths = slots.ANTIGRAVITY_LOGIN_FILES.map((n) => join(appDataDir, n))
  const infos = await Promise.all(paths.map(assertRegularOrAbsent))
  const present = new Set(paths.filter((_, i) => Boolean(infos[i])))
  const readSlot = async (p: string, slot: slots.AntigravityCredentialSlot) => {
    const raw = await readAntigravityCredentialFile(p)
    if (raw && slots.antigravityCredentialSlotOf(parse(raw)) !== slot) {
      throw new Error(`Mismatched ${slot} profile credential: ${p}`)
    }
    return Boolean(raw)
  }
  const [hasLegacy, hasUnified] = await Promise.all([
    readSlot(paths[0]!, 'legacy'),
    readSlot(paths[1]!, 'unified')
  ])
  if (hasLegacy && hasUnified) {
    throw new Error(`Ambiguous profile credential state in ${appDataDir}`)
  }
  const flagInfo = infos[2]
  const state: ManagedProfileCredentialState = hasUnified
    ? { kind: flagInfo ? 'complete' : 'recover-unified-flag', slot: 'unified' }
    : hasLegacy
      ? { kind: flagInfo ? 'recover-legacy-stray-flag' : 'complete', slot: 'legacy' }
      : { kind: 'absent' }
  return { state, present }
}

/** Validates path safety and active slot contents without mutating the profile directory. */
export async function inspectManagedProfileCredentialState(
  input: Pick<ProfileCredentialInput, 'userDataDir' | 'accountId' | 'parseCredential'>
): Promise<ManagedProfileCredentialState> {
  const appDir = antigravityProfileAppDataDir(
    antigravityProfileDir(input.userDataDir, input.accountId)
  )
  await assertContainedNonSymlinkPath(resolve(input.userDataDir), appDir)
  return (
    await inspectAppDataState(appDir, input.parseCredential ?? parseAntigravityNativeCredential)
  ).state
}

async function applySlot<S extends slots.AntigravityCredentialSlot>(
  { userDataDir, accountId, userHome, parseCredential }: ProfileCredentialInput,
  slot: S,
  credentials?: string,
  reconcile = false
) {
  const parse = parseCredential ?? parseAntigravityNativeCredential
  const lockKey = antigravityProfileDir(userDataDir, accountId)
  return withProfileCredLock(lockKey, async () => {
    const { profileDir, appDataDir } = await ensureDir(userDataDir, accountId, { userHome })
    const [legacy, unified, flag] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) => join(appDataDir, n))
    let writeCreds = credentials
    let outcome: 'seeded' | 'recovered' | 'already-seeded' = 'seeded'
    let presentAtInspect: Set<string> | null = null
    if (reconcile) {
      const { state: live, present } = await inspectAppDataState(appDataDir, parse)
      presentAtInspect = present
      if (live.kind === 'complete') {
        return {
          profileDir,
          appDataDir,
          slot: live.slot,
          tokenPath: '',
          outcome: 'already-seeded' as const
        }
      }
      if (live.kind !== 'absent') {
        if (live.slot !== slot) {
          throw new Error(
            `Conflicting profile state: ${live.slot} exists while vault expects ${slot}`
          )
        }
        writeCreds = undefined
        outcome = 'recovered'
      }
    } else {
      await Promise.all([legacy, unified, flag].map(assertRegularOrAbsent))
    }
    const tokenPath = join(appDataDir, slots.antigravityTokenFileForSlot(slot))
    if (writeCreds !== undefined) {
      await writeCredentialFileAtomic(tokenPath, Buffer.from(writeCreds, 'utf8'), undefined, true)
    }
    await assertValidSlotToken(tokenPath, slot, parse)
    if (slot === 'unified') {
      await assertRegularOrAbsent(flag)
      await writeCredentialFileAtomic(flag, Buffer.alloc(0), undefined, true)
    }
    for (const stale of slot === 'unified' ? [legacy] : [flag, unified]) {
      if (presentAtInspect && !presentAtInspect.has(stale)) {
        continue
      }
      await assertRegularOrAbsent(stale)
      await fs.rm(stale, { force: true })
    }
    return { profileDir, appDataDir, slot, tokenPath, outcome }
  })
}

/** Completes an interrupted unified seed by writing the missing marker after verifying the unified token. */
export const completeManagedProfileUnifiedFlag = (input: ProfileCredentialInput) =>
  applySlot(input, 'unified')

/** Atomically seeds one managed profile's private credential slot and clears stale sibling files. */
export function seedManagedProfileCredential(
  input: ProfileCredentialInput & { credentials: string }
) {
  const parse = input.parseCredential ?? parseAntigravityNativeCredential
  const slot = slots.antigravityCredentialSlotOf(parse(input.credentials))
  return applySlot(input, slot, input.credentials)
}

/** Rechecks on-disk state inside the profile lock, preserving concurrent logins and compatible repairs. */
export function reconcileManagedProfileCredential(
  input: ProfileCredentialInput & {
    credentials: string
    expectedSlot?: slots.AntigravityCredentialSlot
  }
) {
  const parse = input.parseCredential ?? parseAntigravityNativeCredential
  const slot = input.expectedSlot ?? slots.antigravityCredentialSlotOf(parse(input.credentials))
  return applySlot(input, slot, input.credentials, true)
}
