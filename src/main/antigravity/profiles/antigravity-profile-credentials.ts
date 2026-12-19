import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import {
  AntigravityProfilePathError,
  antigravityProfileDir,
  ensureAntigravityProfileDir as ensureDir,
  readRegularNoFollowBounded
} from './antigravity-profile-paths'

const MAX_CREDENTIAL_BYTES = 64 * 1024
const profileCredLocks = new Map<string, Promise<unknown>>()

export type ProfileCredentialInput = {
  userDataDir: string
  accountId: string
  userHome?: string
}

const assertRegularOrAbsent = async (p: string) => {
  const e = await lstatIfPresent(p)
  if (e && (e.isSymbolicLink() || !e.isFile())) {
    throw new AntigravityProfilePathError(`Refusing non-regular credential target: ${p}`)
  }
}

async function assertValidSlotToken(tokenPath: string, slot: slots.AntigravityCredentialSlot) {
  const raw = await readRegularNoFollowBounded(tokenPath, MAX_CREDENTIAL_BYTES)
  const text = raw.toString('utf8')
  if (!text.trim()) {
    throw new Error(`Missing or empty ${slot} credential token: ${tokenPath}`)
  }
  const parsed = parseAntigravityNativeCredential(text)
  if (slots.antigravityCredentialSlotOf(parsed) !== slot) {
    throw new Error(`Credential token at ${tokenPath} does not match ${slot} slot`)
  }
}

function withProfileCredLock<T>(profileDir: string, fn: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? profileDir.toLowerCase() : profileDir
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

async function applySlot<S extends slots.AntigravityCredentialSlot>(
  { userDataDir, accountId, userHome }: ProfileCredentialInput,
  slot: S,
  credentials?: string
) {
  const lockKey = antigravityProfileDir(userDataDir, accountId)
  return withProfileCredLock(lockKey, async () => {
    const { profileDir, appDataDir } = await ensureDir(userDataDir, accountId, { userHome })
    const [legacy, unified, flag] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) => join(appDataDir, n))
    await Promise.all([legacy, unified, flag].map(assertRegularOrAbsent))
    const tokenPath = join(appDataDir, slots.antigravityTokenFileForSlot(slot))
    if (credentials !== undefined) {
      await writeCredentialFileAtomic(tokenPath, Buffer.from(credentials, 'utf8'), undefined, true)
    }
    await assertValidSlotToken(tokenPath, slot)
    if (slot === 'unified') {
      await assertRegularOrAbsent(flag)
      await writeCredentialFileAtomic(flag, Buffer.alloc(0), undefined, true)
    }
    for (const stale of slot === 'unified' ? [legacy] : [flag, unified]) {
      await assertRegularOrAbsent(stale)
      await fs.rm(stale, { force: true })
    }
    return { profileDir, appDataDir, slot, tokenPath }
  })
}

/** Completes an interrupted unified seed by writing the missing marker after verifying the unified token. */
export const completeManagedProfileUnifiedFlag = (input: ProfileCredentialInput) =>
  applySlot(input, 'unified')

/** Atomically seeds one managed profile's private credential slot and clears stale sibling files. */
export function seedManagedProfileCredential(
  input: ProfileCredentialInput & { credentials: string }
) {
  const slot = slots.antigravityCredentialSlotOf(
    parseAntigravityNativeCredential(input.credentials)
  )
  return applySlot(input, slot, input.credentials)
}
