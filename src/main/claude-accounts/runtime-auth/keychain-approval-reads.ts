import {
  readKeychainPassword,
  waitForSharedKeychainRead
} from '../../macos-keychain/generic-password'

export const APPROVAL_TIMEOUT_MS = 60_000
const QUIET_MS = 10 * 60_000
type Read = { started: number; result: Promise<string | null> }
const reads = new Map<string, Read | number>()
const key = (service: string, account: string) => `${service}\0${account}`

export function approvalFailure(error: unknown) {
  const code = error instanceof Error && 'code' in error ? error.code : null
  if (code === 'ETIMEDOUT') {
    return 'timeout'
  }
  return code === 51 || code === 128 || code === 36 ? 'refused' : undefined
}

export function forgetKeychainApproval(service: string, account: string): void {
  reads.delete(key(service, account))
}

function current(id: string) {
  const entry = reads.get(id)
  if (typeof entry === 'number' && Date.now() >= entry) {
    reads.delete(id)
    return undefined
  }
  return entry
}

export function canBatch(service: string, account: string): boolean {
  return !current(key(service, account))
}

export function trackRead(service: string, account: string, result: Promise<string | null>): Read {
  const id = key(service, account)
  const read = { started: Date.now(), result }
  reads.set(id, read)
  function finish(error?: unknown) {
    if (reads.get(id) !== read) {
      return
    }
    if (approvalFailure(error)) {
      reads.set(id, Date.now() + QUIET_MS)
    } else {
      reads.delete(id)
    }
  }
  void result.then(() => finish(), finish)
  return read
}

function start(service: string, account: string): Read {
  return trackRead(service, account, readKeychainPassword(service, account, APPROVAL_TIMEOUT_MS))
}

// Stop further alias and fallback lookups when the caller leaves, without ending the shared read.
export function waitForClaudeKeychainRead<T>(
  lookup: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  return waitForSharedKeychainRead(lookup(controller.signal)).finally(() => controller.abort())
}

export function readInBackground(
  service: string,
  account: string,
  signal: AbortSignal
): Promise<string | null> {
  signal.throwIfAborted()
  const entry = current(key(service, account))
  if (typeof entry === 'number') {
    throw new Error('Could not read the macOS Keychain item for the Claude login.')
  }
  return (entry ?? start(service, account)).result
}

export async function readForSignIn(service: string, account: string) {
  const joined = current(key(service, account))
  if (typeof joined === 'object') {
    try {
      return { value: await joined.result, started: joined.started }
    } catch (error) {
      if (approvalFailure(error) !== 'timeout') {
        throw error
      }
    }
  }
  const entry = current(key(service, account))
  const read = typeof entry === 'object' ? entry : start(service, account)
  return { value: await read.result, started: read.started }
}

export function writeAndVerify(service: string, account: string, write: () => Promise<void>) {
  const previous = current(key(service, account))
  const verify = async () => {
    if (typeof previous === 'object') {
      await previous.result.catch(() => {})
    }
    await write()
    return readKeychainPassword(service, account, APPROVAL_TIMEOUT_MS)
  }
  return trackRead(service, account, verify()).result
}
