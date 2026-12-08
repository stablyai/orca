import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as hydrateShellPath from './hydrate-shell-path'
import {
  _resetHydrateShellPathCache,
  configureWindowsShellPathHydration,
  withLaunchPath
} from './hydrate-shell-path'
import {
  captureLoginShellEnvironment,
  loginShellEnvironmentRevision
} from './login-shell-environment'

vi.mock('./hydrate-shell-path', async (actual) => {
  const module = await actual<typeof hydrateShellPath>()
  return { ...module, withLaunchPath: vi.fn(module.withLaunchPath) }
})

const launchPath = process.env.PATH
const originalShell = process.env.SHELL
let dir: string | null = null

afterEach(() => {
  vi.useRealTimers()
  process.env.PATH = launchPath
  if (originalShell === undefined) {
    delete process.env.SHELL
  } else {
    process.env.SHELL = originalShell
  }
  _resetHydrateShellPathCache()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = null
  }
})

it.skipIf(process.platform === 'win32')(
  'runs the profile on the launch PATH, so profile entries appear once',
  async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-login-shell-'))
    const rcBin = join(dir, 'rc-bin')
    const orcaSeeded = join(dir, 'orca-seeded-bin')
    const shell = join(dir, 'fake-shell')
    // Stands in for `zsh -ilc`: the "rc file" prepends rcBin, then the command runs.
    writeFileSync(shell, `#!/bin/sh\nexport PATH="${rcBin}:$PATH"\nexec /bin/sh -c "$2"\n`)
    chmodSync(shell, 0o755)
    // Startup hydration already merged the profile's entries and Orca's seeded dirs into process.env.
    process.env.PATH = [rcBin, launchPath, orcaSeeded].join(delimiter)

    const capture = await captureLoginShellEnvironment({ shellOverride: shell })

    expect(capture.status).toBe('captured')
    const segments = capture.env.PATH!.split(delimiter)
    expect(segments.filter((segment) => segment === rcBin)).toHaveLength(1)
    expect(segments[0]).toBe(rcBin)
    expect(segments).toContain(orcaSeeded)
  }
)

it.skipIf(process.platform === 'win32')('a cached read builds no probe env', async () => {
  vi.mocked(withLaunchPath).mockClear()
  const spawner = vi.fn(async () => ({ PATH: '/captured' }))
  const shellOverride = '/bin/cached-read-shell'
  expect((await captureLoginShellEnvironment({ shellOverride, spawner })).status).toBe('captured')
  expect(vi.mocked(withLaunchPath)).toHaveBeenCalledTimes(1)

  await captureLoginShellEnvironment({ shellOverride, spawner })
  await captureLoginShellEnvironment({ shellOverride, spawner, cachedOnly: true })
  expect(spawner).toHaveBeenCalledTimes(1)
  expect(vi.mocked(withLaunchPath)).toHaveBeenCalledTimes(1)
})

it('preserves a cached primary-shell capture when a later run falls back to the fallback shell', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  process.env.SHELL = 'pwsh.exe'
  configureWindowsShellPathHydration('pwsh.exe', null, 'powershell.exe')

  const env = { TEST_CASE: 'preserve-primary-over-fallback-shell' }
  let failPrimary = false
  const spawner = vi.fn(async (shell: string) => {
    if (shell === 'pwsh.exe') {
      return failPrimary ? null : { PATH: '/primary/bin', PROFILE_VAR: 'primary' }
    }
    if (shell === 'powershell.exe') {
      return { PATH: '/fallback/bin', PROFILE_VAR: 'fallback' }
    }
    return null
  })

  const first = await captureLoginShellEnvironment({ env, spawner })
  expect(first).toEqual({
    status: 'captured',
    env: { PATH: '/primary/bin', PROFILE_VAR: 'primary' }
  })
  const revisionAfterPrimary = loginShellEnvironmentRevision()

  failPrimary = true
  vi.advanceTimersByTime(1000)
  await captureLoginShellEnvironment({ env, spawner, startedAfter: Date.now() })

  expect(loginShellEnvironmentRevision()).toBe(revisionAfterPrimary)
  expect(await captureLoginShellEnvironment({ env, spawner, cachedOnly: true })).toEqual({
    status: 'captured',
    env: { PATH: '/primary/bin', PROFILE_VAR: 'primary' }
  })
  expect(await captureLoginShellEnvironment({ env, spawner })).toEqual({
    status: 'captured',
    env: { PATH: '/primary/bin', PROFILE_VAR: 'primary' }
  })
})

it('caches a fallback-shell capture until primary succeeds and still refreshes under keepCaptured', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  process.env.SHELL = 'pwsh.exe'
  configureWindowsShellPathHydration('pwsh.exe', null, 'powershell.exe')

  const env = { TEST_CASE: 'fallback-shell-upgrades-to-primary' }
  let primaryAvailable = false
  const spawner = vi.fn(async (shell: string) => {
    if (shell === 'pwsh.exe') {
      return primaryAvailable ? { PATH: '/primary/bin' } : null
    }
    if (shell === 'powershell.exe') {
      return { PATH: '/fallback/bin' }
    }
    return null
  })

  const initial = await captureLoginShellEnvironment({ env, spawner })
  expect(initial).toEqual({ status: 'captured', env: { PATH: '/fallback/bin' } })
  expect(await captureLoginShellEnvironment({ env, spawner, cachedOnly: true })).toEqual({
    status: 'captured',
    env: { PATH: '/fallback/bin' }
  })

  primaryAvailable = true
  vi.advanceTimersByTime(10_000)
  await captureLoginShellEnvironment({
    env,
    spawner,
    refreshAfterMs: 10_000,
    keepCaptured: true
  })
  await vi.advanceTimersByTimeAsync(0)

  expect(await captureLoginShellEnvironment({ env, spawner, cachedOnly: true })).toEqual({
    status: 'captured',
    env: { PATH: '/primary/bin' }
  })

  const callsAfterPrimary = spawner.mock.calls.length
  vi.advanceTimersByTime(10_000)
  await captureLoginShellEnvironment({
    env,
    spawner,
    refreshAfterMs: 10_000,
    keepCaptured: true
  })
  expect(spawner).toHaveBeenCalledTimes(callsAfterPrimary)
})
