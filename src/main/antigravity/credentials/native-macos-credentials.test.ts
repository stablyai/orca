import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { antigravityAutomaticSelectionGate } from './native-account-selection-commit'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import {
  AntigravityKeychainAccessError,
  readAntigravityMacOSCredentialPresence,
  readAntigravityMacOSCredentialPresenceDetail,
  readAntigravityMacOSCredentialRevision,
  writeAntigravityMacOSCredential
} from './native-macos-credentials'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

// `security find-generic-password` without -w, as macOS 15 prints it (trimmed).
const attributes = (mdat: string, cdat = '20261127100000') =>
  `keychain: "/Users/someone/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>="antigravity"\n    "cdat"<timedate>=0x00  "${cdat}Z\\000"\n    "mdat"<timedate>=0x00  "${mdat}Z\\000"\n    "svce"<blob>="gemini"\n`

function answer(result: {
  code: number | null
  stdout?: string
  timedOut?: boolean
  signal?: NodeJS.Signals | null
}) {
  vi.mocked(runProcess).mockResolvedValueOnce({
    signal: null,
    stderr: '',
    stdout: '',
    timedOut: false,
    ...result
  })
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.mocked(runProcess).mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('fingerprints agy’s keychain item from its attributes alone, changing when agy rewrites it', async () => {
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: 0, stdout: attributes('20261127235449') })
  answer({ code: 44 })
  const first = await readAntigravityMacOSCredentialRevision()
  // mdat counts whole seconds: a write later in 23:54:48 would keep this fingerprint.
  expect(first).toMatchObject({
    createdAt: '20261127100000Z',
    stableFrom: Date.UTC(2026, 10, 27, 23, 54, 49),
    settled: true
  })
  expect((await readAntigravityMacOSCredentialRevision())?.fingerprint).toBe(first?.fingerprint)
  const refreshed = await readAntigravityMacOSCredentialRevision()
  expect(refreshed?.fingerprint).not.toBe(first?.fingerprint)
  // An in-place mdat update keeps cdat unchanged.
  expect(refreshed?.createdAt).toBe('20261127100000Z')
  expect(await readAntigravityMacOSCredentialRevision()).toBeNull()
  // -w (or -g) would read the secret, which can raise the keychain's access dialog.
  for (const [spec] of vi.mocked(runProcess).mock.calls) {
    expect(spec.args).not.toContain('-w')
    expect(spec.args).not.toContain('-g')
  }
})

it('reports a refused or unanswered keychain write as keychain access, and other failures as not', async () => {
  const login = JSON.stringify({ access_token: 'a', refresh_token: 'r', token_type: 'Bearer' })
  for (const code of [36, 51, 128]) {
    answer({ code })
    await expect(writeAntigravityMacOSCredential(login)).rejects.toBeInstanceOf(
      AntigravityKeychainAccessError
    )
  }
  answer({ code: 1 })
  const other = await writeAntigravityMacOSCredential(login).catch((error: unknown) => error)
  expect(other).not.toBeInstanceOf(AntigravityKeychainAccessError)
})

it('reports a locked macOS keychain as locked even when the item attribute lookup succeeds, and a slow check as timeout', async () => {
  // Locked keychain: find-generic-password without -w still exits 0, so lock status must be checked.
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: 0, stdout: 'locked\n' })
  expect(await readAntigravityMacOSCredentialPresenceDetail()).toEqual({
    presence: 'locked',
    modifiedAtMs: Date.UTC(2026, 10, 27, 23, 54, 48)
  })

  // Unlocked keychain: default callers use the strict 3s probe and inspect the exact keychain returned by security(1).
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: 0, stdout: 'unlocked\n' })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('present')
  expect(vi.mocked(runProcess).mock.calls.at(-1)?.[0]).toMatchObject({
    program: '/usr/bin/osascript',
    timeoutMs: 3000,
    args: expect.arrayContaining(['/Users/someone/Library/Keychains/login.keychain-db'])
  })

  // Default callers reject a slow clean exit without rechecking attributes.
  vi.mocked(runProcess).mockClear()
  const defaultSlowSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(4_500)
  try {
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: 0, stdout: 'unlocked\n' })
    expect(await readAntigravityMacOSCredentialPresenceDetail()).toEqual({
      presence: 'timeout',
      modifiedAtMs: Date.UTC(2026, 10, 27, 23, 54, 48)
    })
    expect(runProcess).toHaveBeenCalledTimes(2)
  } finally {
    defaultSlowSpy.mockRestore()
  }

  // A killed/timed-out probe never trusts `unlocked` stdout, even when delayed unlock is enabled.
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, timedOut: true, stdout: 'unlocked\n' })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('timeout')
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, timedOut: true, stdout: 'unlocked\n' })
  expect(
    await readAntigravityMacOSCredentialPresence(undefined, { allowDelayedUnlock: true })
  ).toBe('timeout')

  // Opt-in callers (read-only usage refresh) allow the 8s teardown window and recheck attributes on slow clean exit.
  const slowPresentSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(4_500)
  try {
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: 0, stdout: 'unlocked\n' })
    answer({ code: 0, stdout: attributes('20261127235448') })
    expect(
      await readAntigravityMacOSCredentialPresenceDetail(undefined, { allowDelayedUnlock: true })
    ).toEqual({
      presence: 'present',
      modifiedAtMs: Date.UTC(2026, 10, 27, 23, 54, 48),
      delayed: true
    })
    expect(vi.mocked(runProcess).mock.calls.at(-2)?.[0]).toMatchObject({
      program: '/usr/bin/osascript',
      timeoutMs: 8000
    })
    expect(vi.mocked(runProcess).mock.calls.at(-1)?.[0]).toMatchObject({
      program: '/usr/bin/security',
      args: expect.arrayContaining(['/Users/someone/Library/Keychains/login.keychain-db'])
    })
  } finally {
    slowPresentSpy.mockRestore()
  }

  // A deleted item during the slow exit reports timeout (never delayed `absent` that could trigger recovery unlink).
  const slowAbsentSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(4_500)
  try {
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: 0, stdout: 'unlocked\n' })
    answer({ code: 44 })
    expect(
      await readAntigravityMacOSCredentialPresenceDetail(undefined, { allowDelayedUnlock: true })
    ).toEqual({
      presence: 'timeout',
      modifiedAtMs: Date.UTC(2026, 10, 27, 23, 54, 48)
    })
  } finally {
    slowAbsentSpy.mockRestore()
  }

  // A cancellation queued after the delayed probe resolves returns timeout instead of calling security again.
  vi.mocked(runProcess).mockClear()
  const abortAfterProbe = new AbortController()
  const abortSlowSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(4_500)
  try {
    answer({ code: 0, stdout: attributes('20261127235448') })
    vi.mocked(runProcess).mockImplementationOnce(async () => {
      abortAfterProbe.abort()
      vi.spyOn(abortAfterProbe.signal, 'aborted', 'get').mockReturnValueOnce(false)
      return { signal: null, stderr: '', stdout: 'unlocked\n', timedOut: false, code: 0 }
    })
    expect(
      await readAntigravityMacOSCredentialPresenceDetail(undefined, {
        signal: abortAfterProbe.signal,
        allowDelayedUnlock: true
      })
    ).toEqual({
      presence: 'timeout',
      modifiedAtMs: Date.UTC(2026, 10, 27, 23, 54, 48)
    })
    expect(runProcess).toHaveBeenCalledTimes(2)
  } finally {
    abortSlowSpy.mockRestore()
  }
  // An interrupted or timed-out lock probe never turns stdout `locked` into a hard stop.
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, timedOut: true, stdout: 'locked\n' })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('timeout')
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, signal: 'SIGTERM', stdout: 'locked\n' })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('timeout')
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, timedOut: true, stdout: 'locked\n' })
  expect(
    await readAntigravityMacOSCredentialPresence(undefined, { allowDelayedUnlock: true })
  ).toBe('timeout')

  // A slow clean `locked` exit within the opt-in timeout still reports locked.
  const slowLockedSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(4_500)
  try {
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: 0, stdout: 'locked\n' })
    expect(
      await readAntigravityMacOSCredentialPresence(undefined, { allowDelayedUnlock: true })
    ).toBe('locked')
  } finally {
    slowLockedSpy.mockRestore()
  }

  // A pre-aborted caller signal returns timeout without invoking security.
  vi.mocked(runProcess).mockClear()
  const preAborted = new AbortController()
  preAborted.abort()
  expect(
    await readAntigravityMacOSCredentialPresenceDetail(undefined, { signal: preAborted.signal })
  ).toEqual({ presence: 'timeout', modifiedAtMs: null })
  expect(runProcess).not.toHaveBeenCalled()

  // An aborted caller signal always reports timeout even if stdout already arrived.
  const abortMidProbe = new AbortController()
  vi.mocked(runProcess)
    .mockResolvedValueOnce({
      signal: null,
      stderr: '',
      stdout: attributes('20261127235448'),
      timedOut: false,
      code: 0
    })
    .mockImplementationOnce(async () => {
      abortMidProbe.abort()
      return { signal: null, stderr: '', stdout: 'unlocked\n', timedOut: false, code: 0 }
    })
  expect(
    await readAntigravityMacOSCredentialPresence(undefined, { signal: abortMidProbe.signal })
  ).toBe('timeout')

  // A lock check that didn't answer says nothing about the lock, so a later one may pass.
  answer({ code: 0, stdout: attributes('20261127235448') })
  answer({ code: null, timedOut: true })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('timeout')
  answer({ code: null, timedOut: true })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('timeout')

  // Missing item: exits early as absent without calling osascript.
  vi.mocked(runProcess).mockClear()
  answer({ code: 44 })
  expect(await readAntigravityMacOSCredentialPresence()).toBe('absent')
  expect(runProcess).toHaveBeenCalledTimes(1)
})

it('defers automatic account selection as busy when osascript prints locked then times out or is killed, while stopping on clean locked exit', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-macos-auto-select-'))
  for (const name of [
    'SSH_TTY',
    'SSH_CLIENT',
    'SSH_CONNECTION',
    'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'
  ]) {
    vi.stubEnv(name, '')
  }
  try {
    const backend = createAntigravityHostCredentialBackend(home)
    const gate = antigravityAutomaticSelectionGate(() => ({
      backend,
      briefAccessFailed: false,
      pending: () => 0
    }))

    // Timed out after printing `locked`: retryable busy deferral, not a keychain stop.
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: null, timedOut: true, stdout: 'locked\n' })
    expect(await gate.check()).toBe('busy')

    // Killed by signal after printing `locked`: retryable busy deferral, not a keychain stop.
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: null, signal: 'SIGTERM', stdout: 'locked\n' })
    expect(await gate.check()).toBe('busy')

    // Clean `locked` exit: hard keychain stop.
    answer({ code: 0, stdout: attributes('20261127235448') })
    answer({ code: 0, stdout: 'locked\n' })
    expect(await gate.check()).toBe('keychain')
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
