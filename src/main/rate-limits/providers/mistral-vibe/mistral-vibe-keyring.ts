import { runProcess } from '@orca/process-host'
import { secretServiceProcessEnvironment } from '../../../linux-secret-service/session-bus-environment'
import { loadWindowsSecurityAsync } from '../../../../shared/secure-storage/windows-security-addon'

const KEYRING_TIMEOUT_MS = 5_000

export type KeyringLookupResult =
  | { status: 'found'; value: string }
  | { status: 'missing' }
  | { status: 'tool-missing' }
  | { status: 'aborted' }

function decodeWindowsKeyringBlob(bytes: Uint8Array): string | null {
  // Python keyring's Windows backend writes the secret as UTF-16LE.
  if (bytes.byteLength % 2 !== 0) {
    return null
  }
  try {
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

async function readWindowsKeyring(
  service: string,
  username: string,
  signal?: AbortSignal
): Promise<KeyringLookupResult> {
  if (signal?.aborted) {
    return { status: 'aborted' }
  }
  const loaded = await loadWindowsSecurityAsync()
  if (signal?.aborted) {
    return { status: 'aborted' }
  }
  if ('error' in loaded) {
    throw new Error('The Windows credential store is unavailable')
  }
  // The generic legacy name can belong to another app and the addon cannot check the username.
  const qualified = `${username}@${service}`
  for (const target of service === 'vibe' ? [qualified] : [qualified, service]) {
    let bytes: Uint8Array | null
    try {
      bytes = loaded.addon.readGenericCredential(target)
    } catch (error) {
      // ERROR_NOT_FOUND
      if (error instanceof Error && 'win32Code' in error && error.win32Code === 1168) {
        continue
      }
      throw new Error('The Windows credential store could not be read')
    }
    if (bytes !== null) {
      const decoded = decodeWindowsKeyringBlob(bytes)
      if (decoded !== null) {
        return { status: 'found', value: decoded }
      }
    }
  }
  return { status: 'missing' }
}

export async function readMacOSKeychain(
  service: string,
  account: string,
  attributesOnly = false,
  signal?: AbortSignal
): Promise<KeyringLookupResult> {
  if (signal?.aborted) {
    return { status: 'aborted' }
  }
  const result = await runProcess({
    program: '/usr/bin/security',
    args: [
      'find-generic-password',
      '-s',
      service,
      '-a',
      account,
      ...(attributesOnly ? [] : ['-w'])
    ],
    signal,
    timeoutMs: KEYRING_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  })
  if (signal?.aborted) {
    return { status: 'aborted' }
  }
  if (result.code === 44) {
    return { status: 'missing' }
  }
  if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The macOS Keychain could not be read')
  }
  const trimmed = result.stdout.trim()
  return trimmed ? { status: 'found', value: trimmed } : { status: 'missing' }
}

async function readLinuxKeyring(
  service: string,
  username: string,
  signal?: AbortSignal
): Promise<KeyringLookupResult> {
  if (signal?.aborted) {
    return { status: 'aborted' }
  }
  // `search` without --unlock never prompts a locked keyring on a background poll.
  const result = await runProcess({
    program: 'secret-tool',
    args: ['search', 'service', service, 'username', username],
    env: await secretServiceProcessEnvironment(),
    signal,
    timeoutMs: KEYRING_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  }).catch((error: unknown) => {
    if (signal?.aborted) {
      return null
    }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return 'tool-missing' as const
    }
    throw new Error('The Linux keyring could not be read')
  })
  if (signal?.aborted || result === null) {
    return { status: 'aborted' }
  }
  if (result === 'tool-missing') {
    return { status: 'tool-missing' }
  }
  if (result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The Linux keyring could not be read')
  }
  if (result.code !== 0) {
    // secret-tool exits 1 when nothing matches.
    if (result.code === 1 && !result.stdout.trim()) {
      return { status: 'missing' }
    }
    throw new Error('The Linux keyring could not be read')
  }
  const secret = /^secret = (.*)$/m.exec(result.stdout)?.[1]
  if (!secret && /^\[/m.test(result.stdout)) {
    throw new Error('The Linux keyring is locked')
  }
  return secret ? { status: 'found', value: secret } : { status: 'missing' }
}

export function readMistralVibeKeyring(
  service: string,
  username: string,
  signal?: AbortSignal
): Promise<KeyringLookupResult> {
  if (process.platform === 'win32') {
    return readWindowsKeyring(service, username, signal)
  }
  if (process.platform === 'darwin') {
    return readMacOSKeychain(service, username, false, signal)
  }
  if (process.platform === 'linux') {
    return readLinuxKeyring(service, username, signal)
  }
  return Promise.resolve({ status: 'missing' })
}
