import { privateAntigravityAccountsEnabled } from '../accounts/agy-account-selection'
import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'
import { runProcess } from '@orca/process-host'
import {
  decodeAntigravityKeychainValue,
  encodeAntigravityKeychainValue,
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { ANTIGRAVITY_KEYCHAIN_PROMPT_WAIT_MS } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { markPublishedError } from './native-file-credential-stage'
import { HostCopyError } from '../../../shared/host-copy/host-copy-error'
import {
  antigravityKeyringAccountForSlot,
  type AntigravityCredentialSlot
} from './native-credential-slot'

function requireMacOS(): void {
  if (process.platform !== 'darwin') {
    throw new Error('The Antigravity macOS credential store is unavailable on this host.')
  }
}

// Attribute reads raise no dialog, so they answer quickly or not at all.
const ATTRIBUTE_READ_WAIT_MS = 3000

const strictProbeRunner = new AsyncLocalStorage<true>()

export function withStrictMacOSProbeRunner<T>(operation: () => Promise<T>): Promise<T> {
  return strictProbeRunner.run(true, operation)
}

const briefAccess = new AsyncLocalStorage<true>()

/** Runs `operation` with every keychain read and write in it giving up after a few seconds rather
 *  than wait for an answer to a keychain dialog: for work nobody asked for, like a chat start. */
export function withBriefKeychainAccess<T>(operation: () => Promise<T>): Promise<T> {
  return briefAccess.run(true, operation)
}

export function keychainAccessIsBrief(): boolean {
  return briefAccess.getStore() === true
}

const secretWaitMs = () =>
  keychainAccessIsBrief() ? ATTRIBUTE_READ_WAIT_MS : ANTIGRAVITY_KEYCHAIN_PROMPT_WAIT_MS

async function runSecurity(
  args: string[],
  timeoutMs: number,
  input?: string,
  signal?: AbortSignal,
  strict = false
) {
  try {
    return await (strict ? runProcessSpecOnPosixWorkerStrict : runProcess)({
      program: '/usr/bin/security',
      args,
      input,
      timeoutMs,
      maxOutputBytes: 64 * 1024,
      terminationBarrier: args.includes('-w') && privateAntigravityAccountsEnabled(),
      signal
    })
  } catch {
    // Child-process errors may embed credential-bearing output.
    throw new Error('The Antigravity macOS credential store could not be accessed.')
  }
}

export type AntigravityMacOSCredentialTarget = {
  service: string
  account: string
  keychainPath?: string
}
export const macosCredentialTargetForSlot = (
  slot: AntigravityCredentialSlot
): AntigravityMacOSCredentialTarget => ({
  service: 'gemini',
  account: antigravityKeyringAccountForSlot(slot)
})
const nativeTarget = macosCredentialTargetForSlot('legacy')
const UNIFIED_ACCOUNT = antigravityKeyringAccountForSlot('unified')

// security exits with the low byte of the Security framework status.
const ITEM_NOT_FOUND = 44 // errSecItemNotFound
const ACCESS_REFUSED = new Set([51, 128]) // errSecAuthFailed (Deny), errSecUserCanceled (Cancel)
const NO_DIALOG = 36 // errSecInteractionNotAllowed: a locked keychain with no dialog to unlock it

/** The keychain refused agy's login or didn't answer: a dialog was denied, cancelled, left
 *  unanswered or couldn't be shown. */
export class AntigravityKeychainAccessError extends HostCopyError {
  constructor(
    code: 'antigravityKeychainUnanswered' | 'antigravityKeychainDenied',
    readonly locked = false
  ) {
    super(
      code === 'antigravityKeychainDenied' && privateAntigravityAccountsEnabled()
        ? 'antigravityKeychainShowDenied'
        : code
    )
    countAgy(locked ? 'locked' : 'keychain')
  }
}

/** A refused or unanswered keychain call, or null when the failure was something else. */
function accessFailure(
  result: Awaited<ReturnType<typeof runProcess>>
): AntigravityKeychainAccessError | null {
  if (result.timedOut || result.code === NO_DIALOG) {
    return new AntigravityKeychainAccessError(
      'antigravityKeychainUnanswered',
      result.code === NO_DIALOG
    )
  }
  if (result.code !== null && ACCESS_REFUSED.has(result.code)) {
    return new AntigravityKeychainAccessError('antigravityKeychainDenied')
  }
  return null
}

function readFailure(result: Awaited<ReturnType<typeof runProcess>>): Error {
  return (
    accessFailure(result) ?? new Error('The Antigravity macOS credential store could not be read.')
  )
}

/** agy's keychain item as its attributes describe it, read without the secret so macOS asks for no
 *  access. `fingerprint` hashes all attributes (changes on `mdat` for any rewrite, including token
 *  refreshes); `createdAt` changes only when the keychain item is recreated. */
export type AntigravityKeychainRevision = {
  fingerprint: string
  /** Opaque creation key for the slot's item: bare `cdat` for legacy, `unified:<cdat>` for unified.
   *  An in-place update, token refresh or sign-in alike, may keep it. */
  createdAt?: string
  /** `mdat` counts whole seconds, so another write before this time keeps the fingerprint. */
  stableFrom: number
  /** Read at or after `stableFrom`: no later write can share the fingerprint. */
  settled: boolean
}

const CDAT = /"cdat"<timedate>=0x[0-9A-Fa-f]+\s+"(\d{14}Z)/
const MDAT = /"mdat"<timedate>=0x[0-9A-Fa-f]+\s+"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z/
const KEYCHAIN_PATH = /^keychain:\s+"(.+)"$/m
// SecKeychainGetStatus reads kSecUnlockStateStatus (bit 0) without ever showing an unlock dialog.
const KEYCHAIN_LOCK_CHECK_JXA =
  'ObjC.import("Security");function run(a){var s=Ref(),e;if(a.length>0&&a[0]){var r=Ref();e=$.SecKeychainOpen(a[0],r);if(e!==0)return"error";e=$.SecKeychainGetStatus(r[0],s)}else{e=$.SecKeychainGetStatus(null,s)}if(e!==0)return"error";return(s[0]&1)?"unlocked":"locked"}'

function modifiedAtMs(attributes: string): number | null {
  const match = MDAT.exec(attributes)
  if (!match) {
    return null
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
  return Date.UTC(year, month - 1, day, hour, minute, second)
}

function stableFrom(attributes: string): number {
  const modified = modifiedAtMs(attributes)
  return modified === null ? Number.POSITIVE_INFINITY : modified + 1000
}

/** The default keychain unless given a path. */
export async function readMacOSKeychainLock(
  keychainPath?: string,
  signal?: AbortSignal
): Promise<'unlocked' | 'locked' | 'timeout'> {
  try {
    const result = await (
      strictProbeRunner.getStore() ? runProcessSpecOnPosixWorkerStrict : runProcess
    )({
      program: '/usr/bin/osascript',
      args: [
        '-l',
        'JavaScript',
        '-e',
        KEYCHAIN_LOCK_CHECK_JXA,
        ...(keychainPath ? ['--', keychainPath] : [])
      ],
      timeoutMs: ATTRIBUTE_READ_WAIT_MS,
      maxOutputBytes: 4 * 1024,
      signal
    })
    if (signal?.aborted || result.timedOut || result.signal) {
      return 'timeout'
    }
    return result.code === 0 && result.stdout.trim() === 'unlocked' ? 'unlocked' : 'locked'
  } catch {
    return 'timeout'
  }
}

const attributeArgs = ({ service, account, keychainPath }: AntigravityMacOSCredentialTarget) => [
  'find-generic-password',
  '-s',
  service,
  '-a',
  account,
  ...(keychainPath ? [keychainPath] : [])
]

/** Null when there is no item. */
export async function readAntigravityMacOSCredentialRevision(
  target = nativeTarget,
  signal?: AbortSignal
): Promise<AntigravityKeychainRevision | null> {
  requireMacOS()
  const startedAt = Date.now()
  const result = await runSecurity(
    attributeArgs(target),
    ATTRIBUTE_READ_WAIT_MS,
    undefined,
    signal,
    strictProbeRunner.getStore() || Boolean(signal && process.versions.electron)
  )
  if (!result.timedOut && !result.signal && !result.outputTruncated) {
    if (result.code === ITEM_NOT_FOUND) {
      return null
    }
    if (result.code === 0 && result.stdout) {
      const stable = stableFrom(result.stdout)
      const cdat = CDAT.exec(result.stdout)?.[1]
      const createdAt = cdat && target.account === UNIFIED_ACCOUNT ? `unified:${cdat}` : cdat
      return {
        fingerprint: createHash('sha256').update(result.stdout).digest('hex'),
        ...(createdAt ? { createdAt } : {}),
        stableFrom: stable,
        settled: startedAt >= stable
      }
    }
  }
  throw readFailure(result)
}

export type AntigravityMacOSCredentialPresenceDetail = {
  presence: 'present' | 'absent' | 'locked' | 'timeout'
  modifiedAtMs: number | null
}

/** Whether agy's keychain item exists and its keychain is unlocked, without raising any dialog,
 *  along with the item's `mdat` timestamp when attributes were read. */
export async function readAntigravityMacOSCredentialPresenceDetail(
  target = nativeTarget,
  options?: { signal?: AbortSignal }
): Promise<AntigravityMacOSCredentialPresenceDetail> {
  requireMacOS()
  const signal = options?.signal
  const detail = (
    presence: AntigravityMacOSCredentialPresenceDetail['presence'],
    modifiedAtMs: number | null = null
  ): AntigravityMacOSCredentialPresenceDetail => ({ presence, modifiedAtMs })
  if (signal?.aborted) {
    return detail('locked')
  }
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await runSecurity(
      attributeArgs(target),
      ATTRIBUTE_READ_WAIT_MS,
      undefined,
      signal,
      strictProbeRunner.getStore()
    )
  } catch {
    return detail('timeout')
  }
  if (signal?.aborted || result.timedOut || result.signal) {
    return detail('timeout')
  }
  if (result.code === ITEM_NOT_FOUND && !result.outputTruncated) {
    return detail('absent')
  }
  if (result.outputTruncated || result.code !== 0 || !result.stdout) {
    return detail('locked')
  }
  // Attribute lookups succeed even when the keychain is locked; verify unlock state non-interactively.
  const keychainPath = KEYCHAIN_PATH.exec(result.stdout)?.[1] ?? target.keychainPath
  const lock = await readMacOSKeychainLock(keychainPath, signal)
  return detail(lock === 'unlocked' ? 'present' : lock, modifiedAtMs(result.stdout))
}

/** Whether agy's keychain item exists and its keychain is unlocked, without raising any dialog.
 *  `timeout`: a check didn't answer in time, which says nothing about the lock. */
export async function readAntigravityMacOSCredentialPresence(
  target = nativeTarget,
  options?: { signal?: AbortSignal }
): Promise<'present' | 'absent' | 'locked' | 'timeout'> {
  return (await readAntigravityMacOSCredentialPresenceDetail(target, options)).presence
}

export async function readAntigravityMacOSCredential(
  target = nativeTarget
): Promise<AntigravityNativeCredential | null> {
  requireMacOS()
  const args = [
    ...attributeArgs({ service: target.service, account: target.account }),
    '-w',
    ...(target.keychainPath ? [target.keychainPath] : [])
  ]
  const result = await runSecurity(args, secretWaitMs())
  if (!result.timedOut && !result.signal && !result.outputTruncated) {
    if (result.code === ITEM_NOT_FOUND) {
      return null
    }
    if (result.code === 0) {
      return parseAntigravityNativeCredential(decodeAntigravityKeychainValue(result.stdout))
    }
  }
  throw readFailure(result)
}

export async function writeAntigravityMacOSCredential(
  contents: string,
  target = nativeTarget,
  beforeWrite?: () => void
): Promise<void> {
  requireMacOS()
  parseAntigravityNativeCredential(contents)
  const encoded = encodeAntigravityKeychainValue(contents)
  const values = [target.service, target.account, target.keychainPath ?? '']
  if (values.some((value) => /[\r\n"\\]/.test(value))) {
    throw new Error('The Antigravity macOS credential target is invalid.')
  }
  const keychain = target.keychainPath ? ` "${target.keychainPath}"` : ''
  const input = `add-generic-password -U -s "${target.service}" -a "${target.account}" -w ${encoded}${keychain}\n`
  // Avoid truncating credentials in security’s limited interactive command buffer.
  if (Buffer.byteLength(input) > 4096) {
    throw new Error('Antigravity credentials exceed the macOS credential command limit.')
  }
  beforeWrite?.()
  const result = await runSecurity(['-i'], secretWaitMs(), input)
  if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
    const error =
      accessFailure(result) ??
      new Error('The Antigravity macOS credential store could not be updated.')
    // Timeout/signal/truncation after `security -i` started may already have updated the keychain item.
    throw result.timedOut || result.signal || result.outputTruncated
      ? markPublishedError(error)
      : error
  }
  try {
    const actual = await readAntigravityMacOSCredential(target)
    if (actual?.contents !== contents) {
      throw new Error('The Antigravity macOS credential update could not be verified.')
    }
  } catch (error) {
    throw markPublishedError(error)
  }
}
