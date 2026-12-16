import { runProcess } from '@orca/process-host'
import { secretServiceProcessEnvironment } from '../linux-secret-service/session-bus-environment'
import {
  decodeAntigravityKeychainValue,
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import {
  antigravityKeyringAccountForSlot,
  type AntigravityCredentialSlot
} from './native-credential-slot'

// agy stores each login slot with go-keyring's Secret Service provider: keyring.Set("gemini", account).
export function linuxCredentialSpec(slot: AntigravityCredentialSlot = 'legacy') {
  const account = antigravityKeyringAccountForSlot(slot)
  return {
    attributes: ['service', 'gemini', 'username', account],
    label: `Password for '${account}' on 'gemini'`
  }
}
const LOGIN_COLLECTION = '/org/freedesktop/secrets/collection/login'
const DEFAULT_COLLECTION = '/org/freedesktop/secrets/aliases/default'
// secret-tool silently truncates stdin secrets at 8 KiB.
const MAX_SECRET_BYTES = 8191

function requireLinux(): void {
  if (process.platform !== 'linux') {
    throw new Error('The Antigravity Linux keyring is unavailable on this host.')
  }
}

/** gdbus or secret-tool, which Orca reads the keyring with, isn't installed; agy talks to the
 *  Secret Service itself, so this says nothing about agy's own store. */
export class AntigravityKeyringToolMissingError extends Error {
  constructor(
    readonly program: 'gdbus' | 'secret-tool',
    message: string
  ) {
    super(message)
  }
}

async function run(
  program: 'gdbus' | 'secret-tool',
  args: string[],
  input?: string,
  signal?: AbortSignal,
  beforeSpawn?: () => void
) {
  let env: NodeJS.ProcessEnv
  try {
    env = await secretServiceProcessEnvironment()
  } catch {
    throw new Error('The Antigravity Linux keyring could not be accessed.')
  }
  beforeSpawn?.()
  try {
    return await runProcess({
      program,
      args,
      input,
      env,
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
      signal
    })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new AntigravityKeyringToolMissingError(
        program,
        program === 'gdbus'
          ? 'Antigravity account switching on Linux needs gdbus (GLib) to reach the keyring. Install it and try again.'
          : 'Antigravity account switching on Linux needs secret-tool. Install libsecret-tools (or your distribution’s equivalent) and try again.'
      )
    }
    // Child-process errors may embed credential-bearing output.
    throw new Error('The Antigravity Linux keyring could not be accessed.')
  }
}

async function getSecretServiceProperty(
  objectPath: string,
  iface: string,
  property: string,
  signal?: AbortSignal
) {
  const result = await run(
    'gdbus',
    [
      'call',
      '--session',
      '--timeout',
      '5',
      '--dest',
      'org.freedesktop.secrets',
      '--object-path',
      objectPath,
      '--method',
      'org.freedesktop.DBus.Properties.Get',
      iface,
      property
    ],
    undefined,
    signal
  )
  if (
    signal?.aborted ||
    result.timedOut ||
    result.signal ||
    result.outputTruncated ||
    /Timeout was reached|DBus\.Error\.(NoReply|Timeout|TimedOut)/.test(result.stderr)
  ) {
    throw new Error('The Antigravity Linux keyring did not respond.')
  }
  if (result.code === 0) {
    return { value: result.stdout }
  }
  // agy reads its token file after any keyring error but a timeout, e.g. no bus or no collection.
  return null
}

/** Mirrors go-keyring's GetLoginCollection; null means agy falls back to its credential file. */
async function resolveAgyCollection(signal?: AbortSignal): Promise<string | null> {
  const collections = await getSecretServiceProperty(
    '/org/freedesktop/secrets',
    'org.freedesktop.Secret.Service',
    'Collections',
    signal
  )
  if (!collections) {
    return null
  }
  const path = collections.value.includes(`'${LOGIN_COLLECTION}'`)
    ? LOGIN_COLLECTION
    : DEFAULT_COLLECTION
  const locked = await getSecretServiceProperty(
    path,
    'org.freedesktop.Secret.Collection',
    'Locked',
    signal
  )
  if (!locked) {
    return null
  }
  if (locked.value.includes('<true>')) {
    throw new Error(
      'Your Linux keyring is locked, so Orca cannot read or switch the Antigravity account. Unlock the keyring (for example in Passwords and Keys) and try again.'
    )
  }
  if (!locked.value.includes('<false>')) {
    throw new Error('The Antigravity Linux keyring could not be accessed.')
  }
  return path
}

function readFailed(): Error {
  return new Error('The Antigravity Linux keyring could not be read.')
}

// `search` prints the raw secret, which may span lines, between these two line prefixes.
const SEARCH_SECRET_START = '\nsecret = '
const SEARCH_SECRET_END = '\ncreated = '

async function search(
  attributes: string[],
  signal?: AbortSignal
): Promise<AntigravityNativeCredential> {
  const result = await run('secret-tool', ['search', ...attributes], undefined, signal)
  const start = result.stdout.indexOf(SEARCH_SECRET_START)
  const end = result.stdout.lastIndexOf(SEARCH_SECRET_END)
  if (
    signal?.aborted ||
    result.code !== 0 ||
    result.timedOut ||
    result.signal ||
    result.outputTruncated ||
    start === -1 ||
    end < start + SEARCH_SECRET_START.length
  ) {
    throw readFailed()
  }
  const secret = result.stdout.slice(start + SEARCH_SECRET_START.length, end)
  return parseAntigravityNativeCredential(decodeAntigravityKeychainValue(secret))
}

async function lookup(
  attributes: string[],
  signal?: AbortSignal
): Promise<AntigravityNativeCredential | null> {
  const result = await run('secret-tool', ['lookup', ...attributes], undefined, signal)
  if (!signal?.aborted && !result.timedOut && !result.signal && !result.outputTruncated) {
    if (result.code === 0 && result.stdout) {
      return parseAntigravityNativeCredential(decodeAntigravityKeychainValue(result.stdout))
    }
    // secret-tool exits 1 silently when no item matches.
    if (result.code === 1 && !result.stdout && !result.stderr.trim()) {
      return null
    }
    // libsecret before 0.21.8 looks up only exactly text/plain secrets, but go-keyring labels agy's
    // with a charset, which KDE's ksecretd keeps; search prints any content type.
    if (result.code === 1 && result.stderr.includes('secret does not contain a textual password')) {
      return search(attributes, signal)
    }
  }
  throw readFailed()
}

/** Whether the Linux keyring collection is locked or unresponsive, checked without unlocking. */
export async function isAntigravityLinuxKeyringLocked(signal?: AbortSignal): Promise<boolean> {
  requireLinux()
  try {
    await resolveAgyCollection(signal)
    return false
  } catch (error) {
    return !(error instanceof AntigravityKeyringToolMissingError)
  }
}

export async function readAntigravityLinuxCredential(options?: {
  signal?: AbortSignal
  slot?: AntigravityCredentialSlot
}): Promise<AntigravityNativeCredential | null> {
  requireLinux()
  const signal = options?.signal
  return (await resolveAgyCollection(signal))
    ? lookup(linuxCredentialSpec(options?.slot).attributes, signal)
    : null
}

export async function writeAntigravityLinuxCredential(
  contents: string,
  beforeWrite?: () => void,
  slot: AntigravityCredentialSlot = 'legacy'
): Promise<void> {
  requireLinux()
  parseAntigravityNativeCredential(contents)
  if (Buffer.byteLength(contents) > MAX_SECRET_BYTES) {
    throw new Error('Antigravity credentials exceed the Linux keyring command limit.')
  }
  const collection = await resolveAgyCollection()
  if (!collection) {
    throw new Error('The Antigravity Linux keyring is unavailable.')
  }
  const { attributes, label } = linuxCredentialSpec(slot)
  // Same attributes and collection as go-keyring, so the store replaces agy's item in place.
  const result = await run(
    'secret-tool',
    ['store', `--collection=${collection}`, `--label=${label}`, ...attributes],
    contents,
    undefined,
    beforeWrite
  )
  if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The Antigravity Linux keyring could not be updated.')
  }
  if ((await lookup(attributes))?.contents !== contents) {
    throw new Error('The Antigravity Linux keyring update could not be verified.')
  }
}
