import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FAKE_USER_SID } from '../../shared/secure-storage/windows-security-addon.test-fixture'
import { credential as agyCredential } from './native-account-test-fixtures'

const TARGET = 'gemini:antigravity'

class FakeCredReadFailure extends Error {
  constructor(
    readonly win32Code: number,
    readonly syscall = 'CredReadW'
  ) {
    super(`CredReadW failed with Win32 error ${win32Code}`)
  }
}

type Credential = { bytes: Buffer | null }

function setup(read: () => Uint8Array | null) {
  const reads = vi.fn(read)
  vi.doMock('../../shared/secure-storage/windows-security-addon', () => ({
    loadWindowsSecurityAsync: vi.fn(async () => ({
      addon: {
        currentUserSid: () => FAKE_USER_SID,
        readGenericCredential: reads,
        writeGenericCredential: () => {},
        compareAndWriteGenericCredential: () => true,
        hasNativeExport: () => true
      },
      userSid: FAKE_USER_SID
    }))
  }))
  return reads
}

let credential: Credential

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  credential = { bytes: Buffer.from(agyCredential('subject-1'), 'utf8') }
})

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../../shared/secure-storage/windows-security-addon')
})

it('reads agy’s login once when the first CredReadW succeeds', async () => {
  const reads = setup(() => credential.bytes)
  const { readAntigravityWindowsCredential } = await import('./native-windows-credentials')

  expect(await readAntigravityWindowsCredential(TARGET)).not.toBeNull()

  expect(reads).toHaveBeenCalledTimes(1)
})

it('retries a read denied while agy rewrites its credential item', async () => {
  let attempts = 0
  const reads = setup(() => {
    attempts++
    if (attempts < 3) {
      throw new FakeCredReadFailure(5)
    }
    return credential.bytes
  })
  const { readAntigravityWindowsCredential } = await import('./native-windows-credentials')

  const pending = readAntigravityWindowsCredential(TARGET)
  await vi.runAllTimersAsync()

  expect(await pending).not.toBeNull()
  expect(reads).toHaveBeenCalledTimes(3)
})

it('gives up after the retries instead of hanging on a store that keeps failing', async () => {
  const reads = setup(() => {
    throw new FakeCredReadFailure(1312)
  })
  const { readAntigravityWindowsCredential } = await import('./native-windows-credentials')

  const pending = readAntigravityWindowsCredential(TARGET).catch((error: unknown) => error)
  await vi.runAllTimersAsync()

  await expect(pending).resolves.toBeInstanceOf(Error)
  expect(reads).toHaveBeenCalledTimes(3)
})

it('does not retry a read error that a moment later cannot fix', async () => {
  const reads = setup(() => {
    throw new FakeCredReadFailure(6)
  })
  const { readAntigravityWindowsCredential } = await import('./native-windows-credentials')

  const pending = readAntigravityWindowsCredential(TARGET).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1)

  await expect(pending).resolves.toBeInstanceOf(Error)
  expect(reads).toHaveBeenCalledTimes(1)
})

it('still reports a missing item as no login, without a retry', async () => {
  const reads = setup(() => {
    throw new FakeCredReadFailure(1168)
  })
  const { readAntigravityWindowsCredential } = await import('./native-windows-credentials')

  await expect(readAntigravityWindowsCredential(TARGET)).resolves.toBeNull()
  expect(reads).toHaveBeenCalledTimes(1)
})

it('retries the backend read an account move uses, not just the standalone read', async () => {
  let attempts = 0
  const reads = setup(() => {
    attempts++
    if (attempts < 3) {
      throw new FakeCredReadFailure(5)
    }
    return credential.bytes
  })
  const { createAntigravityWindowsCredentialBackend } = await import('./native-windows-credentials')
  const backend = createAntigravityWindowsCredentialBackend('/home/u', () => false)

  const pending = backend.read()
  await vi.runAllTimersAsync()

  await expect(pending).resolves.toMatchObject({ contents: expect.any(String) })
  expect(reads).toHaveBeenCalledTimes(3)
})
