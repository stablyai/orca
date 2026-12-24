import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fetchFireworksNexusUsage } from './fireworks-nexus-fetcher'
import { readFireworksNexusStatus } from '../../../fireworks-nexus/nexus-status-probe'

const dirs: string[] = []

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-nexus-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function result(stdout: string) {
  return { code: 0, signal: null, stdout, stderr: '', timedOut: false }
}

function options(stdout: string, home: string) {
  return {
    homeDir: home,
    platform: 'darwin' as const,
    resolveEnvironment: async () => ({ HOME: home, PATH: '/usr/bin' }),
    resolveCommand: async (command: string) => (command === 'nexus' ? '/opt/nexus' : null),
    resolveCwd: async () => home,
    runCommand: async () => result(stdout),
    now: () => 1_000
  }
}

async function writeStanding(home: string, name: string, value: unknown): Promise<void> {
  const dir = join(home, '.nexus', 'statusline-refresh')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), JSON.stringify(value))
}

const SIGNED_IN = JSON.stringify({
  auth: { signedIn: true, email: 'dev@example.com', accountId: 'acct', reason: '' },
  keyExpiresAt: '2027-01-05T00:00:00.000Z',
  perHarness: [
    { id: 'claude', enabled: true, installed: true },
    { id: 'codex', enabled: true, installed: true },
    { id: 'pi', enabled: false, installed: false }
  ]
})

describe('fetchFireworksNexusUsage', () => {
  it('maps the newest sanitized plan usage cache into session and monthly windows', async () => {
    const home = await tempHome()
    await writeStanding(home, 'credit-standing-aaaaaaaaaaaaaaaa.json', {
      fetchedAt: 1_500,
      status: 'ok',
      monthlyUsedPercent: 42.5,
      sessionUsedPercent: 12
    })
    await writeStanding(home, 'credit-standing-bbbbbbbbbbbbbbbb.json', {
      fetchedAt: 1_000,
      status: 'ok',
      monthlyUsedPercent: 10,
      sessionUsedPercent: null
    })
    await writeStanding(home, 'credit-standing-cccccccccccccccc.json', {
      fetchedAt: 2_000,
      status: 'ok',
      monthlyUsedPercent: 'bad'
    })

    await expect(fetchFireworksNexusUsage(options(SIGNED_IN, home))).resolves.toEqual({
      provider: 'fireworks-nexus',
      session: { usedPercent: 12, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      monthly: {
        usedPercent: 42.5,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: null
      },
      updatedAt: 1_500,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        credentialSource: 'nexus-cli',
        authProvenance: 'acct'
      }
    })
  })

  it('tags readings with account provenance and marks unknown failures unverified', async () => {
    const home = await tempHome()
    await writeStanding(home, 'credit-standing-aaaaaaaaaaaaaaaa.json', {
      fetchedAt: 1_000,
      status: 'ok',
      monthlyUsedPercent: 42.5,
      sessionUsedPercent: null
    })
    const otherAccount = JSON.stringify({
      auth: { signedIn: true, email: 'other@example.com', accountId: 'other', reason: '' },
      perHarness: []
    })

    await expect(fetchFireworksNexusUsage(options(SIGNED_IN, home))).resolves.toMatchObject({
      usageMetadata: { authProvenance: 'acct' }
    })
    await expect(fetchFireworksNexusUsage(options(otherAccount, home))).resolves.toMatchObject({
      usageMetadata: { authProvenance: 'other' }
    })
    await expect(fetchFireworksNexusUsage(options('not json', home))).resolves.toMatchObject({
      status: 'error',
      usageMetadata: { authProvenance: 'unverified' }
    })
  })

  it('binds readings to the current key fingerprint when minted-key.json is present', async () => {
    const home = await tempHome()
    const current = 'a'.repeat(64)
    await mkdir(join(home, '.nexus'), { recursive: true })
    await writeFile(
      join(home, '.nexus', 'minted-key.json'),
      JSON.stringify({ keyFingerprint: current })
    )
    await writeStanding(home, 'credit-standing-aaaaaaaaaaaaaaaa.json', {
      fetchedAt: 1_000,
      status: 'ok',
      monthlyUsedPercent: 42.5,
      sessionUsedPercent: null
    })
    await writeStanding(home, 'credit-standing-bbbbbbbbbbbbbbbb.json', {
      fetchedAt: 5_000,
      status: 'ok',
      monthlyUsedPercent: 99,
      sessionUsedPercent: 99
    })

    const limits = await fetchFireworksNexusUsage(options(SIGNED_IN, home))
    expect(limits.monthly?.usedPercent).toBe(42.5)
    expect(limits.session).toBeNull()
    expect(limits.updatedAt).toBe(1_000)
  })

  it('honors a no-plan record for the current key instead of an older usable one', async () => {
    const home = await tempHome()
    const current = 'b'.repeat(64)
    await mkdir(join(home, '.nexus'), { recursive: true })
    await writeFile(
      join(home, '.nexus', 'minted-key.json'),
      JSON.stringify({ keyFingerprint: current })
    )
    await writeStanding(home, 'credit-standing-bbbbbbbbbbbbbbbb.json', {
      fetchedAt: 5_000,
      status: 'none'
    })
    await writeStanding(home, 'credit-standing-aaaaaaaaaaaaaaaa.json', {
      fetchedAt: 9_000,
      status: 'ok',
      monthlyUsedPercent: 99,
      sessionUsedPercent: 99
    })

    await expect(fetchFireworksNexusUsage(options(SIGNED_IN, home))).resolves.toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'no-subscription' }
    })
  })

  it('considers every cache file when no key fingerprint is known', async () => {
    const home = await tempHome()
    for (let index = 0; index < 20; index++) {
      const suffix = index.toString(16).padStart(16, '0')
      await writeStanding(home, `credit-standing-${suffix}.json`, {
        fetchedAt: 1_000 + index,
        status: 'ok',
        monthlyUsedPercent: index,
        sessionUsedPercent: null
      })
    }
    const limits = await fetchFireworksNexusUsage(options(SIGNED_IN, home))
    expect(limits.monthly?.usedPercent).toBe(19)
    expect(limits.updatedAt).toBe(1_019)
  })

  it('reports signed-out, expired, unreachable, and missing-plan states with their failure kinds', async () => {
    const home = await tempHome()
    const signedOut = (reason: string) =>
      JSON.stringify({ auth: { signedIn: false, email: '', accountId: '', reason } })

    await expect(
      fetchFireworksNexusUsage(options(signedOut('no-key'), home))
    ).resolves.toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    })
    await expect(
      fetchFireworksNexusUsage(options(signedOut('rejected'), home))
    ).resolves.toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'stale-token' }
    })
    await expect(
      fetchFireworksNexusUsage(options(signedOut('unreachable'), home))
    ).resolves.toMatchObject({
      status: 'error',
      usageMetadata: { failureKind: 'network' }
    })
    await expect(fetchFireworksNexusUsage(options(SIGNED_IN, home))).resolves.toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'usage-unavailable' }
    })
    await expect(fetchFireworksNexusUsage(options('not json', home))).resolves.toMatchObject({
      status: 'error',
      usageMetadata: { failureKind: 'parse' }
    })
  })

  it('reports the Nexus CLI as unavailable when it is not installed', async () => {
    const home = await tempHome()
    const limits = await fetchFireworksNexusUsage({
      ...options(SIGNED_IN, home),
      resolveCommand: async () => null
    })
    expect(limits).toMatchObject({
      status: 'unavailable',
      usageMetadata: { failureKind: 'cli-unavailable' }
    })
  })
})

describe('readFireworksNexusStatus', () => {
  it('reads sign-in, key expiry, routed harnesses, and credit standing without the key', async () => {
    const home = await tempHome()
    const status = await readFireworksNexusStatus(
      options(
        JSON.stringify({
          auth: { signedIn: true, email: 'dev@example.com', accountId: 'acct', reason: '' },
          keyExpiresAt: '2027-01-05T00:00:00.000Z',
          creditStanding: {
            status: 'depleted',
            limit: 'monthly',
            label: 'credits used up',
            billingUrl: 'https://nexus.fireworks.ai/settings/billing'
          },
          perHarness: [
            { id: 'claude', enabled: true, installed: true },
            { id: 'pi', enabled: false, installed: false }
          ]
        }),
        home
      )
    )
    expect(status).toEqual({
      cliAvailable: true,
      signedIn: true,
      email: 'dev@example.com',
      accountId: 'acct',
      keyExpiresAt: '2027-01-05T00:00:00.000Z',
      harnesses: [
        { id: 'claude', enabled: true, installed: true },
        { id: 'pi', enabled: false, installed: false }
      ],
      creditStanding: {
        status: 'depleted',
        limit: 'monthly',
        label: 'credits used up',
        billingUrl: 'https://nexus.fireworks.ai/settings/billing'
      },
      error: null
    })
  })
})
