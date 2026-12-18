import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as LocalRegularFileRead from '../filesystem/local-file-io/local-regular-file-read'

const { runProcess, configReadGate } = vi.hoisted(() => {
  const configReadGate: { next: (() => Promise<void>) | null } = { next: null }
  return { runProcess: vi.fn(), configReadGate }
})

vi.mock('@topo/process-host', () => ({ runProcess }))
vi.mock('../filesystem/local-file-io/local-regular-file-read', async (importOriginal) => {
  const actual = await importOriginal<typeof LocalRegularFileRead>()
  return {
    ...actual,
    readLocalFileBounded: async (...args: Parameters<typeof actual.readLocalFileBounded>) => {
      const bytes = await actual.readLocalFileBounded(...args)
      if (configReadGate.next) {
        const wait = configReadGate.next
        configReadGate.next = null
        await wait()
      }
      return bytes
    }
  }
})

const says = (answer: object) => ({
  code: 0,
  signal: null,
  stdout: `${JSON.stringify(answer)}\n`,
  stderr: '',
  timedOut: false
})

describe('grokUpdateCheckRelease channel and config cache invalidation', () => {
  let grokHome: string

  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
    configReadGate.next = null
    grokHome = mkdtempSync(join(tmpdir(), 'topo-grok-check-'))
  })

  afterEach(() => {
    rmSync(grokHome, { recursive: true, force: true })
  })

  it('reuses the hourly cache when config is unchanged and re-checks immediately on channel or config switch for the same install', async () => {
    const configPath = join(grokHome, 'config.toml')
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    const env = { GROK_HOME: grokHome }
    const source = { program: '/unified/grok', installed: '2.0.15', env }

    runProcess
      .mockResolvedValueOnce(says({ latestVersion: '2.0.15' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.18' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.19' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.15' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.20' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.21' }))

    const { grokUpdateCheckRelease } = await import('./grok-update-check')

    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })
    // Unchanged config and install stays cached with zero extra checks.
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(1)

    // Switching channel in config.toml on the same installed version immediately re-checks.
    writeFileSync(configPath, '[cli]\nchannel = "unified-alpha"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.18',
      fresh: true
    })
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.18',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(2)

    // Same-byte-length edit within the same timestamp tick still invalidates the cache.
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    writeFileSync(configPath, '[cli]\nchannel = "nightly"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.19',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(3)

    // GROK_UPDATE_CHANNEL override invalidates the cache for the same install.
    expect(
      await grokUpdateCheckRelease(
        { ...source, env: { ...env, GROK_UPDATE_CHANNEL: 'unified' } },
        false,
        60_000
      )
    ).toEqual({ value: '2.0.15', fresh: true })
    expect(runProcess).toHaveBeenCalledTimes(4)

    // Fleet managed_config.toml and requirements.toml changes also invalidate the cache.
    writeFileSync(join(grokHome, 'managed_config.toml'), '[cli]\nchannel = "enterprise"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.20',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(5)

    writeFileSync(join(grokHome, 'requirements.toml'), '[cli]\nmaximum_version = "2.0.21"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.21',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(6)
  })

  it('does not block on an outwaited old-channel check or let it overwrite the new channel answer', async () => {
    const configPath = join(grokHome, 'config.toml')
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    const source = { program: '/unified/grok', installed: '2.0.15', env: { GROK_HOME: grokHome } }

    let finishOldChannel!: (result: object) => void
    runProcess
      .mockImplementationOnce(() => new Promise((resolve) => (finishOldChannel = resolve)))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.18' }))

    const { grokUpdateCheckRelease } = await import('./grok-update-check')

    // First check on unified times out and marks the old channel check outwaited.
    expect(await grokUpdateCheckRelease(source, false, 5)).toEqual({ value: null, fresh: false })

    // Switching channel starts a fresh check immediately instead of returning the outwaited empty result.
    writeFileSync(configPath, '[cli]\nchannel = "unified-alpha"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.18',
      fresh: true
    })

    // The slow old-channel check finishing later must not clobber the new channel's cached answer.
    finishOldChannel(says({ latestVersion: '2.0.15' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.18',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(2)
  })

  it('never falls back to the previous channel offer when the new channel check fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const configPath = join(grokHome, 'config.toml')
    writeFileSync(configPath, '[cli]\nchannel = "unified-alpha"\n')
    const source = { program: '/unified/grok', installed: '2.0.15', env: { GROK_HOME: grokHome } }

    runProcess
      .mockResolvedValueOnce(says({ latestVersion: '2.0.18' }))
      .mockResolvedValueOnce(says({ latestVersion: null, error: 'offline' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.15' }))

    const { grokUpdateCheckRelease } = await import('./grok-update-check')

    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.18',
      fresh: true
    })

    // Switching to unified when offline must not reuse unified-alpha's stale 2.0.18 offer.
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: null,
      fresh: false
    })

    // Changing config again (e.g. fixing a broken mirror) checks immediately without old backoff.
    writeFileSync(configPath, '[cli]\nchannel = "stable"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(3)
  })

  it('normalizes Windows case-insensitive env vars and detects channel switches through them', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const configPath = join(grokHome, 'config.toml')
      writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
      runProcess
        .mockResolvedValueOnce(says({ latestVersion: '2.0.15' }))
        .mockResolvedValueOnce(says({ latestVersion: '2.0.18' }))

      const { grokUpdateCheckRelease } = await import('./grok-update-check')

      expect(
        await grokUpdateCheckRelease(
          {
            program: 'C:\\grok\\grok.exe',
            installed: '2.0.15',
            env: { grok_home: grokHome, grok_update_channel: 'unified' }
          },
          false,
          60_000
        )
      ).toEqual({ value: '2.0.15', fresh: true })

      // Different env key casing for the same values hits the cache.
      expect(
        await grokUpdateCheckRelease(
          {
            program: 'C:\\grok\\grok.exe',
            installed: '2.0.15',
            env: { GROK_HOME: grokHome, GROK_UPDATE_CHANNEL: 'unified' }
          },
          false,
          60_000
        )
      ).toEqual({ value: '2.0.15', fresh: true })
      expect(runProcess).toHaveBeenCalledTimes(1)

      // Changing the lowercase Windows env var invalidates immediately.
      expect(
        await grokUpdateCheckRelease(
          {
            program: 'C:\\grok\\grok.exe',
            installed: '2.0.15',
            env: { grok_home: grokHome, grok_update_channel: 'unified-alpha' }
          },
          false,
          60_000
        )
      ).toEqual({ value: '2.0.18', fresh: true })
      expect(runProcess).toHaveBeenCalledTimes(2)

      const { grokConfigLocations } = await import('./grok-unified-release')
      expect(grokConfigLocations({ USERPROFILE: 'C:\\Users\\alice' }, 'win32')).toEqual({
        grokHome: 'C:\\Users\\alice\\.grok',
        requirementFiles: ['C:\\Users\\alice\\.grok\\requirements.toml'],
        managedFiles: ['C:\\Users\\alice\\.grok\\managed_config.toml'],
        userConfigFile: 'C:\\Users\\alice\\.grok\\config.toml'
      })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
  })

  it('prevents an older out-of-order config stamp from overwriting a newer matching check on A -> B -> A', async () => {
    const configPath = join(grokHome, 'config.toml')
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    const source = { program: '/unified/grok', installed: '2.0.15', env: { GROK_HOME: grokHome } }

    runProcess
      .mockResolvedValueOnce(says({ latestVersion: '2.0.15' }))
      .mockResolvedValueOnce(says({ latestVersion: '2.0.18' }))

    const { grokUpdateCheckRelease } = await import('./grok-update-check')

    // Prime cache with channel A (unified).
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })

    // Switch to B and pause Call 1 mid-stamp while reading B.
    writeFileSync(configPath, '[cli]\nchannel = "unified-alpha"\n')
    const stalledRead = Promise.withResolvers<void>()
    let reachedGate!: () => void
    const atGate = new Promise<void>((resolve) => {
      reachedGate = resolve
    })
    configReadGate.next = async () => {
      reachedGate()
      await stalledRead.promise
    }
    const call1 = grokUpdateCheckRelease(source, false, 60_000)
    await atGate

    // Switch back to A before Call 1 finishes stamping; Call 2 hits the cached A entry and advances its seq.
    writeFileSync(configPath, '[cli]\nchannel = "unified"\n')
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })

    // Releasing Call 1 must not clobber A's cached entry with the stale earlier observation.
    stalledRead.resolve()
    expect(await call1).toEqual({ value: '2.0.15', fresh: true })
    expect(await grokUpdateCheckRelease(source, false, 60_000)).toEqual({
      value: '2.0.15',
      fresh: true
    })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })
})
