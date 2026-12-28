// agy 1.5.30+ keeps a legacy and a unified login side by side and reads only the one its unified
// session flag selects: `~/.gemini/antigravity-unified-session` where it uses the OS keyring, or
// `<appDataDir>/antigravity-oauth-token-unified-session` where it keeps logins in files.

import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { envValue } from '../chat/antigravity-chat-credential'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT, markPublishedError } from './native-file-credential-stage'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export type AntigravityCredentialSlot = 'legacy' | 'unified'
export type AntigravityActiveSlot = AntigravityCredentialSlot | 'unreadable'

export const ANTIGRAVITY_LEGACY_TOKEN_FILE = 'antigravity-oauth-token'
export const ANTIGRAVITY_UNIFIED_TOKEN_FILE = 'antigravity-oauth-token-unified'
export const ANTIGRAVITY_UNIFIED_SESSION_FILE = 'antigravity-oauth-token-unified-session'
/** The flag's name in `~/.gemini` on a keyring host. */
export const ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE = 'antigravity-unified-session'
export const ANTIGRAVITY_LOGIN_FILES: readonly string[] = [
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE
]

export const antigravityTokenFileForSlot = (slot: AntigravityCredentialSlot): string =>
  slot === 'unified' ? ANTIGRAVITY_UNIFIED_TOKEN_FILE : ANTIGRAVITY_LEGACY_TOKEN_FILE

/** The keyring account (macOS, Linux) or Credential Manager user (Windows) agy stores each slot under. */
export const antigravityKeyringAccountForSlot = (slot: AntigravityCredentialSlot): string =>
  slot === 'unified' ? 'antigravity-unified' : 'antigravity'

export const antigravityCredentialSlotOf = (
  credential: Pick<AntigravityNativeCredential, 'unified'>
): AntigravityCredentialSlot => (credential.unified ? 'unified' : 'legacy')

const TEMP = /^antigravity-oauth-token(?:-unified(?:-session)?)?\..+\.tmp$/
const ARTIFACT = /^antigravity-oauth-token(?:-unified(?:-session)?)?$/

/** Staging temps a crash left behind; never a login file itself. */
export const isAgyLoginTempFileName = (name: string): boolean => TEMP.test(name)

/** Every file a copied agy login leaves in an app-data folder, staging temps included. */
export const isAgyLoginArtifactFileName = (name: string): boolean =>
  ARTIFACT.test(name) || TEMP.test(name)

export function antigravityUnifiedLoginEnabled(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): boolean {
  const raw = envValue(env, 'AGY_UNIFIED_LOGIN', platform)
  return ['', '1', 'true', 'on'].includes((raw ?? '').trim().toLowerCase())
}

/**
 * Ensures agy 1.5.32+ (where unset/empty `AGY_UNIFIED_LOGIN` defaults to legacy) loads the unified
 * slot when Orca's resolved slot is `'unified'`, without overriding an explicit non-empty value.
 */
export function envWithAntigravitySlotUnifiedLogin(
  env: NodeJS.ProcessEnv,
  slot: AntigravityCredentialSlot | null | undefined,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (slot !== 'unified' || envValue(env, 'AGY_UNIFIED_LOGIN', platform)?.trim()) {
    return env
  }
  const next: NodeJS.ProcessEnv = { ...env }
  if (platform === 'win32') {
    for (const key of Object.keys(next)) {
      if (key !== 'AGY_UNIFIED_LOGIN' && key.toUpperCase() === 'AGY_UNIFIED_LOGIN') {
        delete next[key]
      }
    }
  }
  next.AGY_UNIFIED_LOGIN = '1'
  return next
}

/**
 * Sets `AGY_UNIFIED_LOGIN=1` on a mutable launch env overlay when `slot === 'unified'` and the
 * effective env (overlay + inherited) leaves `AGY_UNIFIED_LOGIN` unset or empty.
 */
export function applyAntigravitySlotUnifiedLoginToEnv(
  overlay: NodeJS.ProcessEnv,
  effectiveEnv: Readonly<Record<string, string | undefined>>,
  slot: AntigravityCredentialSlot | null | undefined,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (slot !== 'unified' || envValue(effectiveEnv, 'AGY_UNIFIED_LOGIN', platform)?.trim()) {
    return false
  }
  if (platform === 'win32') {
    for (const key of Object.keys(overlay)) {
      if (key !== 'AGY_UNIFIED_LOGIN' && key.toUpperCase() === 'AGY_UNIFIED_LOGIN') {
        delete overlay[key]
      }
    }
  }
  overlay.AGY_UNIFIED_LOGIN = '1'
  return true
}

export type AntigravitySlotLocation = {
  userHome: string
  /** Where agy keeps its login files; `<userHome>/.gemini/antigravity-cli` unless given. */
  appDataDir?: string
  /** agy bypasses the keyring statically (file storage forced, SSH, WSL, containers, no D-Bus);
   *  not its hour-long fallback after a keyring timeout, which keeps the desktop flag. */
  keyringBypassed: boolean
}

export function antigravityUnifiedSessionFlagPath(location: AntigravitySlotLocation): string {
  return location.keyringBypassed
    ? join(
        location.appDataDir ?? join(location.userHome, '.gemini', 'antigravity-cli'),
        ANTIGRAVITY_UNIFIED_SESSION_FILE
      )
    : join(location.userHome, '.gemini', ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE)
}

const probeUnifiedFlag = (path: string) =>
  stat(path).then(
    () => 'present' as const,
    (e: unknown) => (isDefinitiveAbsence(e) ? ('missing' as const) : ('unreadable' as const))
  )

/** The slot agy reads: `unreadable` when its flag can't be stat'ed, so either may be live. */
export async function resolveActiveAntigravitySlot(
  input: AntigravitySlotLocation & { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }
): Promise<AntigravityActiveSlot> {
  if (!antigravityUnifiedLoginEnabled(input.env ?? process.env, input.platform)) {
    return 'legacy'
  }
  const flag = await probeUnifiedFlag(antigravityUnifiedSessionFlagPath(input))
  return flag === 'present' ? 'unified' : flag === 'missing' ? 'legacy' : 'unreadable'
}

/** Read-only probe for Linux app-data unified session flag when Secret Service falls back to files. */
export async function probeLinuxAppDataUnifiedFlag(
  input: Omit<AntigravitySlotLocation, 'keyringBypassed'> & {
    env?: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
  }
): Promise<'present' | 'missing' | 'unreadable'> {
  if (!antigravityUnifiedLoginEnabled(input.env ?? process.env, input.platform)) {
    return 'missing'
  }
  return probeUnifiedFlag(antigravityUnifiedSessionFlagPath({ ...input, keyringBypassed: true }))
}

/** A private regular flag file; renamed into place so a link there is replaced, not followed. */
export async function writeUnifiedSessionFlag(flagPath: string): Promise<void> {
  await mkdir(dirname(flagPath), { recursive: true, mode: 0o700 })
  const temp = `${flagPath}.${process.pid}-${randomUUID()}.tmp`
  await writeFile(temp, '', { mode: 0o600, flag: 'wx' })
  await rename(temp, flagPath).catch(async (error: unknown) => {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  })
}

export async function removeUnifiedSessionFlag(flagPath: string): Promise<void> {
  await rm(flagPath, { force: true, maxRetries: 3 })
}

/** Where a login is staged in the slot agy doesn't read yet; never asked to publish unless
 *  `publishesOnWrite` is true (e.g. a Linux app-data unified marker already selects the file). */
export type AntigravitySlotMedium = {
  write(contents: string, beforeWrite?: () => void): Promise<void>
  publishesOnWrite?: boolean
}

/** A token file slot, compared against what it holds just before the write. */
export const fileSlotMedium = (
  file: {
    read(): Promise<AntigravityNativeCredential | null>
    write(contents: string, expected: string | null, beforeWrite?: () => void): Promise<void>
  },
  publishesOnWrite = false
): AntigravitySlotMedium => ({
  publishesOnWrite,
  write: async (contents, beforeWrite) =>
    file.write(
      contents,
      publishesOnWrite ? null : ((await file.read())?.contents ?? null),
      publishesOnWrite ? beforeWrite : undefined
    )
})

/** Desktop hosts write a slot's keyring item when the login comes from the keyring or the item
 *  already exists, since agy would read a stale item ahead of a fresh token file. */
export async function chooseAntigravitySlotMedium<T>(input: {
  sourceInKeyring: () => Promise<boolean>
  targetInKeyring: () => Promise<boolean>
  keyring: T
  file: T
}): Promise<T> {
  return (await input.sourceInKeyring()) || (await input.targetInKeyring())
    ? input.keyring
    : input.file
}

function unpublished(error: unknown): unknown {
  if (error instanceof Error && 'published' in error) {
    Object.assign(error, { published: false })
  }
  return error
}

/** Writes a login into the slot it belongs to. Within one slot `writeSameSlot` keeps each
 *  backend's own behavior; across slots the target slot is written first (still unpublished, agy
 *  reads the other one) and the flag move is the single publication point. */
export async function writeSlottedAntigravityCredential(input: {
  contents: string
  expected: string | null
  beforeWrite?: () => void
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  flagPath: string
  /** Optional legacy flag removal hook when multiple unified markers must be reconciled. */
  removeFlag?: () => Promise<void>
  parse?: (contents: string) => AntigravityNativeCredential
  activeSlot: () => Promise<AntigravityActiveSlot>
  /** The login agy reads now, from whichever slot is active. */
  readActive: () => Promise<AntigravityNativeCredential | null>
  writeSameSlot: (
    slot: AntigravityCredentialSlot,
    contents: string,
    expected: string | null,
    beforeWrite?: () => void
  ) => Promise<void>
  /** Optional baseline capture run before `readActive` validates `expected` on a cross-slot switch. */
  prepareCrossSlot?: (
    source: AntigravityCredentialSlot,
    target: AntigravityCredentialSlot
  ) => Promise<void>
  targetMedium: (
    target: AntigravityCredentialSlot,
    source: AntigravityCredentialSlot
  ) => Promise<AntigravitySlotMedium>
  /** Optional zero-prompt check right before flipping the session flag across slots. */
  verifyBeforeFlip?: () => Promise<void>
  /** Optional post-flip check confirming the retired source slot did not change during the flip. */
  verifyAfterFlip?: () => Promise<void>
}): Promise<void> {
  const { contents, expected } = input
  const target = antigravityCredentialSlotOf(
    (input.parse ?? parseAntigravityNativeCredential)(contents)
  )
  if (target === 'unified' && !antigravityUnifiedLoginEnabled(input.env, input.platform)) {
    throw new Error(
      'This Antigravity account uses unified sign-in, which AGY_UNIFIED_LOGIN turns off for agy here.'
    )
  }
  const source = await input.activeSlot()
  if (source === 'unreadable') {
    throw new Error('Orca cannot tell which Antigravity login agy uses; refresh before retrying.')
  }
  if (source === target) {
    await input.writeSameSlot(target, contents, expected, input.beforeWrite)
    // The backend verified the slot it wrote; agy may have moved its flag off it meanwhile.
    if ((await input.activeSlot()) !== target) {
      throw markPublishedError(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
    }
    return
  }
  await input.prepareCrossSlot?.(source, target)
  if (((await input.readActive())?.contents ?? null) !== expected) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  const flipFlag = () =>
    target === 'unified'
      ? writeUnifiedSessionFlag(input.flagPath)
      : (input.removeFlag ?? (() => removeUnifiedSessionFlag(input.flagPath)))()
  const medium = await input.targetMedium(target, source)
  if (medium.publishesOnWrite) {
    if ((await input.activeSlot()) !== source) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    await input.verifyBeforeFlip?.()
    await medium.write(contents, input.beforeWrite)
    if ((await input.activeSlot()) !== source) {
      throw markPublishedError(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
    }
    // Target write already exposed the new login to observers watching the app-data unified marker,
    // so any subsequent flag-write or readback failure must be reported as published.
    try {
      await flipFlag()
      if ((await input.readActive())?.contents !== contents) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      await input.verifyAfterFlip?.()
    } catch (error) {
      throw markPublishedError(error)
    }
    return
  }
  try {
    await medium.write(contents)
  } catch (error) {
    // Only downgrade a published error if the active slot never moved off `source` onto `target`.
    if ((await input.activeSlot().catch(() => 'unreadable')) === source) {
      throw unpublished(error)
    }
    throw markPublishedError(error)
  }
  if ((await input.activeSlot()) !== source) {
    throw markPublishedError(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
  }
  try {
    await input.verifyBeforeFlip?.()
  } catch (error) {
    if ((await input.activeSlot().catch(() => 'unreadable')) !== source) {
      throw markPublishedError(error)
    }
    throw error
  }
  input.beforeWrite?.()
  // Both flag writes (`rename`) and removals (`rm` without `recursive`) fail atomically without
  // flipping the active slot, so only post-flip readback errors are marked published.
  await flipFlag()
  try {
    if ((await input.readActive())?.contents !== contents) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    await input.verifyAfterFlip?.()
  } catch (error) {
    throw markPublishedError(error)
  }
}
