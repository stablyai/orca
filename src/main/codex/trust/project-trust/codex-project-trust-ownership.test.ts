/**
 * Ownership for the [projects."<path>"] tables Orca's preflight trust writes:
 * a removed worktree's entry must die with the worktree, while a table that
 * existed at the path before Orca first wrote it stays the user's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markCodexProjectTrusted } from '../../../agent-launch/trust/agent-trust-presets'
import { removeOrcaCreatedProjectTrustEntries } from './codex-project-trust-worker-client'
import {
  syncSystemConfigIntoLegacySharedCodexHome,
  syncSystemConfigIntoManagedCodexHome
} from '../../configuration/settings/codex-config-mirror'
import type * as TomlAtomicWrite from '../../configuration/toml/config-toml-atomic-write'

// Runs just before each config publication, between the grant's read and its write.
const beforePublish: { run: null | ((configPath: string) => void) } = vi.hoisted(() => ({
  run: null
}))

vi.mock('../../configuration/toml/config-toml-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof TomlAtomicWrite>()
  return {
    ...actual,
    writeTomlConfigAtomically: (...args: Parameters<typeof actual.writeTomlConfigAtomically>) => {
      beforePublish.run?.(args[0])
      return actual.writeTomlConfigAtomically(...args)
    }
  }
})

const PROJECT = '/tmp/worktrees/feature-r1'
const OTHER = '/tmp/worktrees/other-r1'

describe('Orca-created project trust lifecycle', () => {
  let userDataDir: string
  let managedConfigPath: string
  let accountConfigPath: string
  let systemConfigPath: string
  let ledgerPath: string
  let previousUserDataPath: string | undefined

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-pretrust-ownership-'))
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = userDataDir
    const managedHome = join(userDataDir, 'codex-runtime-home', 'home')
    const accountHome = join(userDataDir, 'codex-accounts', 'acct-1', 'home')
    const systemHome = join(userDataDir, 'system-home', '.codex')
    for (const home of [managedHome, accountHome, systemHome]) {
      mkdirSync(home, { recursive: true })
    }
    managedConfigPath = join(managedHome, 'config.toml')
    accountConfigPath = join(accountHome, 'config.toml')
    systemConfigPath = join(systemHome, 'config.toml')
    ledgerPath = join(userDataDir, 'codex-project-trust-created.json')
  })

  afterEach(() => {
    beforePublish.run = null
    rmSync(userDataDir, { recursive: true, force: true })
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
  })

  function readLedger(): Record<string, { path: string; written: string }[]> {
    return JSON.parse(readFileSync(ledgerPath, 'utf-8')).created
  }

  it('keeps a replacement checkout’s trust until the path is absent', async () => {
    const checkoutPath = join(userDataDir, 'checkout')
    mkdirSync(checkoutPath)
    await markCodexProjectTrusted(checkoutPath, [managedConfigPath])
    const guard = {
      checkoutPath,
      startedAt: performance.now(),
      check: () => undefined,
      sameOwner: () => true
    }

    await removeOrcaCreatedProjectTrustEntries(checkoutPath, guard)
    expect(readFileSync(managedConfigPath, 'utf8')).toContain('trust_level = "trusted"')

    rmSync(checkoutPath, { recursive: true })
    await removeOrcaCreatedProjectTrustEntries(checkoutPath, guard)
    expect(readFileSync(managedConfigPath, 'utf8')).not.toContain('trust_level')
  })

  it('removes the tables Orca created for a removed worktree, per account, and keeps other paths', async () => {
    await markCodexProjectTrusted(PROJECT, [managedConfigPath, accountConfigPath])
    await markCodexProjectTrusted(OTHER, [managedConfigPath])
    expect(readFileSync(managedConfigPath, 'utf-8')).toContain(`[projects."${PROJECT}"]`)

    await removeOrcaCreatedProjectTrustEntries(PROJECT)

    for (const configPath of [managedConfigPath, accountConfigPath]) {
      expect(readFileSync(configPath, 'utf-8')).not.toContain(`[projects."${PROJECT}"]`)
    }
    expect(readFileSync(managedConfigPath, 'utf-8')).toContain(`[projects."${OTHER}"]`)
    // The record was forgotten, so removing again cannot touch surviving entries.
    await removeOrcaCreatedProjectTrustEntries(PROJECT)
    expect(readFileSync(managedConfigPath, 'utf-8')).toContain(`[projects."${OTHER}"]`)
  })

  it('keeps a table that existed at the path before Orca wrote it', async () => {
    const userTable = [`[projects."${PROJECT}"]`, 'trust_level = "untrusted"', ''].join('\n')
    writeFileSync(managedConfigPath, userTable)
    writeFileSync(accountConfigPath, userTable)

    // An explicit untrusted table is the user's decision, so the preflight grant leaves it alone.
    await markCodexProjectTrusted(PROJECT, [managedConfigPath])

    await removeOrcaCreatedProjectTrustEntries(PROJECT)

    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(userTable)
    expect(readFileSync(accountConfigPath, 'utf-8')).toBe(userTable)
    expect(existsSync(ledgerPath)).toBe(false)
  })

  it.each([
    ['table', `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`],
    ['inline entry', `[projects]\n"${PROJECT}" = { trust_level = "untrusted" }\n`],
    ['inline projects', `projects = { "${PROJECT}" = { trust_level = "untrusted" } }\n`],
    ['dotted key', `projects."${PROJECT}".trust_level = "untrusted"\n`],
    ['triple-quoted value', `[projects."${PROJECT}"]\ntrust_level = """\nuntrusted"""\n`],
    ['escaped value', `[projects."${PROJECT}"]\ntrust_level = "\\u0075ntrusted"\n`],
    ['unparseable file', `[projects."${PROJECT}"]\ntrust_level = "untrusted"\nmodel = \n`]
  ])('pre-trusts nothing when any config marks the folder untrusted: %s', async (_, refusal) => {
    writeFileSync(accountConfigPath, refusal)

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, accountConfigPath, systemConfigPath])
    await removeOrcaCreatedProjectTrustEntries(PROJECT)

    expect(readFileSync(accountConfigPath, 'utf-8')).toBe(refusal)
    for (const untouched of [managedConfigPath, systemConfigPath, ledgerPath]) {
      expect(existsSync(untouched)).toBe(false)
    }
  })

  it('still pre-trusts a folder when only another folder is untrusted', async () => {
    writeFileSync(managedConfigPath, `[projects."${OTHER}"]\ntrust_level = "untrusted"\n`)

    await markCodexProjectTrusted(PROJECT, [managedConfigPath])

    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(
      `[projects."${OTHER}"]\ntrust_level = "untrusted"\n\n[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
    )
  })

  it('lets only the config the launch reads cancel the grant by being unreadable', async () => {
    mkdirSync(systemConfigPath)

    await expect(
      markCodexProjectTrusted(PROJECT, [systemConfigPath, accountConfigPath])
    ).rejects.toThrow()
    expect(existsSync(accountConfigPath)).toBe(false)
    expect(existsSync(ledgerPath)).toBe(false)

    await expect(
      markCodexProjectTrusted(PROJECT, [accountConfigPath, systemConfigPath])
    ).rejects.toThrow()
    expect(readFileSync(accountConfigPath, 'utf-8')).toContain('trust_level = "trusted"')
    expect(Object.keys(readLedger())).toEqual([accountConfigPath])
  })

  it('withdraws tables it already published when a later config turns untrusted mid-grant', async () => {
    const refusal = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`
    const undecided = `[projects."${PROJECT}"]\n\n[tui]\ntheme = "dark"\n`
    writeFileSync(managedConfigPath, 'model = "o3"\n')
    writeFileSync(accountConfigPath, undecided)
    beforePublish.run = (configPath) => {
      if (configPath !== systemConfigPath) {
        return
      }
      beforePublish.run = null
      expect(readFileSync(accountConfigPath, 'utf-8')).toContain('trust_level = "trusted"')
      // A newer edit beside a published table must survive the withdrawal.
      const granted = readFileSync(managedConfigPath, 'utf-8')
      expect(granted).toContain('trust_level = "trusted"')
      writeFileSync(managedConfigPath, `personality = "friendly"\n${granted}`)
      writeFileSync(systemConfigPath, refusal)
    }

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, accountConfigPath, systemConfigPath])

    expect(readFileSync(systemConfigPath, 'utf-8')).toBe(refusal)
    expect(readFileSync(managedConfigPath, 'utf-8').trimEnd()).toBe(
      'personality = "friendly"\nmodel = "o3"'
    )
    expect(readFileSync(accountConfigPath, 'utf-8')).toBe(undecided)
    expect(readLedger()).toEqual({})
  })

  it.each([
    ['trusting the folder', 'untrusted', `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`],
    ['removing the entry', 'untrusted', ''],
    ['removing an escaped entry', '\\u0075ntrusted', ''],
    ['removing a triple-quoted entry', '""\nuntrusted""', '']
  ])('grants again once ~/.codex lifts a mirrored refusal by %s', async (_, spelling, lifted) => {
    const homes = {
      runtimeHomePath: join(accountConfigPath, '..'),
      systemHomePath: join(systemConfigPath, '..')
    }
    const configs = [accountConfigPath, systemConfigPath]
    const refusal = (path: string): string => `[projects."${path}"]\ntrust_level = "${spelling}"\n`
    // Another account's grant trusted OTHER in ~/.codex, which must not lift this account's refusal.
    const otherGrant = `[projects."${OTHER}"]\ntrust_level = "trusted"\n`
    writeFileSync(accountConfigPath, `model = "o3"\n\n${refusal(OTHER)}`)
    writeFileSync(systemConfigPath, `model = "o3"\n\n${otherGrant}\n${refusal(PROJECT)}`)

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    await markCodexProjectTrusted(PROJECT, configs)
    const refused = readFileSync(accountConfigPath, 'utf-8')
    expect(refused).toContain(refusal(PROJECT))
    expect(refused).toContain(refusal(OTHER))
    expect(refused).not.toContain('trust_level = "trusted"')

    writeFileSync(systemConfigPath, `model = "o3"\n\n${otherGrant}\n${lifted}`)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    await markCodexProjectTrusted(PROJECT, configs)
    await markCodexProjectTrusted(OTHER, configs)

    const account = readFileSync(accountConfigPath, 'utf-8')
    expect(account).toContain(`[projects."${PROJECT}"]\ntrust_level = "trusted"\n`)
    expect(account).not.toContain(refusal(PROJECT))
    expect(account).toContain(refusal(OTHER))
    expect(account).not.toContain(otherGrant)
  })

  it.each([
    ['managed', syncSystemConfigIntoManagedCodexHome],
    ['legacy shared', syncSystemConfigIntoLegacySharedCodexHome]
  ])('lifts a refusal an older build copied once, in the %s home', (_, sync) => {
    const homes = {
      runtimeHomePath: join(accountConfigPath, '..'),
      systemHomePath: join(systemConfigPath, '..')
    }
    const refused = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`
    const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
    const accountOnly = `[projects."${OTHER}"]\ntrust_level = "untrusted"\n`
    writeFileSync(
      join(homes.runtimeHomePath, '.orca-config-settings-baseline.json'),
      JSON.stringify({ version: 3, settings: {}, mcpServers: [] })
    )
    writeFileSync(systemConfigPath, trusted)
    writeFileSync(accountConfigPath, `${refused}\n${accountOnly}`)

    sync(homes)
    const lifted = readFileSync(accountConfigPath, 'utf-8')
    expect(lifted).toContain(trusted)
    expect(lifted).toContain(accountOnly)

    // A refusal made after that pass is the account's own.
    writeFileSync(accountConfigPath, refused)
    sync(homes)
    const kept = readFileSync(accountConfigPath, 'utf-8')
    expect(kept).toContain(refused)
    expect(kept).not.toContain(trusted)
  })

  it('does not delete a table the user replaced after Orca created the original', async () => {
    await markCodexProjectTrusted(PROJECT, [managedConfigPath])
    const replacement = [
      `[projects."${PROJECT}"]`,
      'trust_level = "trusted"',
      'followup = "user-added"',
      ''
    ].join('\n')
    writeFileSync(managedConfigPath, replacement)

    await removeOrcaCreatedProjectTrustEntries(PROJECT)

    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(replacement)
    // The spent record is dropped, so a later pass cannot delete the user's table either.
    await removeOrcaCreatedProjectTrustEntries(PROJECT)
    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(replacement)
  })

  it('writes nothing for a project every config already trusts', async () => {
    const trusted = ['model = "o3"', '', `[projects."${PROJECT}"]`, 'trust_level = "trusted"', '']
    for (const configPath of [managedConfigPath, systemConfigPath]) {
      writeFileSync(configPath, trusted.join('\n'))
    }

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, systemConfigPath])

    for (const configPath of [managedConfigPath, systemConfigPath]) {
      expect(readFileSync(configPath, 'utf-8')).toBe(trusted.join('\n'))
      expect(existsSync(`${configPath}.bak`)).toBe(false)
    }
    expect(existsSync(ledgerPath)).toBe(false)
  })

  // A `[projects."…"]` table beside either form is a duplicate key, and Codex then loads nothing.
  it('writes nothing where the projects are inline tables', async () => {
    const inlineEntry = `model = "o3"\n\n[projects]\n"${PROJECT}" = { trust_level = "trusted" }\n`
    const inlineProjects = `projects = { "${OTHER}" = { trust_level = "trusted" } }\n`
    writeFileSync(managedConfigPath, inlineEntry)
    writeFileSync(systemConfigPath, inlineProjects)

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, systemConfigPath])

    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(inlineEntry)
    expect(readFileSync(systemConfigPath, 'utf-8')).toBe(inlineProjects)
    expect(existsSync(ledgerPath)).toBe(false)
  })

  it('records a new grant in every config beside a fleet-sized ledger and configs', async () => {
    const configs = [managedConfigPath, accountConfigPath, systemConfigPath]
    const projectTables = Array.from(
      { length: 3_300 },
      (_, i) =>
        `[projects."/Users/me/orca/workspaces/repo/feature-${i}"]\ntrust_level = "trusted"\n`
    ).join('\n')
    for (const configPath of configs) {
      writeFileSync(configPath, projectTables)
    }
    const seeded: Record<string, { path: string; written: string }[]> = {}
    for (let i = 0; i < 2_856; i++) {
      const key = join(userDataDir, `seed-${i % 7}`, 'config.toml')
      ;(seeded[key] ??= []).push({ path: `/seed/${i}`, written: `[projects."/seed/${i}"]\n` })
    }
    writeFileSync(ledgerPath, JSON.stringify({ version: 1, created: seeded }))

    await markCodexProjectTrusted(PROJECT, configs)

    const ledger = readLedger()
    expect(Object.values(ledger).flat()).toHaveLength(2_859)
    for (const configPath of configs) {
      expect(readFileSync(configPath, 'utf-8')).toContain(`[projects."${PROJECT}"]`)
      expect(ledger[configPath]).toEqual([
        { path: PROJECT, written: `[projects."${PROJECT}"]\ntrust_level = "trusted"\n` }
      ])
    }
  })

  it('loses no ledger records across concurrent launches and removals', async () => {
    const configs = [managedConfigPath, accountConfigPath, systemConfigPath]
    const project = (i: number): string => `/tmp/worktrees/concurrent-${i}`
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => markCodexProjectTrusted(project(i), configs))
    )

    await Promise.all([
      ...Array.from({ length: 6 }, (_, i) => removeOrcaCreatedProjectTrustEntries(project(i))),
      ...Array.from({ length: 6 }, (_, i) => markCodexProjectTrusted(project(12 + i), configs))
    ])

    const ledger = readLedger()
    const expected = Array.from({ length: 12 }, (_, i) => project(6 + i))
    for (const configPath of configs) {
      expect(ledger[configPath].map((entry) => entry.path).sort()).toEqual([...expected].sort())
      const config = readFileSync(configPath, 'utf-8')
      for (const path of expected) {
        expect(config).toContain(`[projects."${path}"]`)
      }
      expect(config).not.toContain(`[projects."${project(0)}"]`)
    }
  })

  it('keeps an edit another writer publishes between the grant reading and replacing a config', async () => {
    writeFileSync(managedConfigPath, 'model = "o3"\n')
    beforePublish.run = (configPath) => {
      beforePublish.run = null
      writeFileSync(configPath, 'model = "gpt-5"\n')
    }

    await markCodexProjectTrusted(PROJECT, [managedConfigPath])

    const config = readFileSync(managedConfigPath, 'utf-8')
    expect(config).toContain('model = "gpt-5"')
    expect(config).not.toContain('model = "o3"')
    expect(config).toContain(`[projects."${PROJECT}"]`)
    expect(readLedger()[managedConfigPath]).toHaveLength(1)
  })

  it('records every table a grant creates before it publishes any config', async () => {
    let ledgerWhenSystemPublished: Record<string, unknown> | null = null
    beforePublish.run = (configPath) => {
      if (configPath === systemConfigPath) {
        ledgerWhenSystemPublished = readLedger()
      }
    }

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, systemConfigPath])

    expect(Object.keys(ledgerWhenSystemPublished ?? {}).sort()).toEqual(
      [managedConfigPath, systemConfigPath].sort()
    )
    await removeOrcaCreatedProjectTrustEntries(PROJECT)
    for (const configPath of [managedConfigPath, systemConfigPath]) {
      expect(readFileSync(configPath, 'utf-8')).not.toContain(`[projects."${PROJECT}"]`)
    }
  })

  it('records a table a redo creates before it publishes the next config', async () => {
    writeFileSync(managedConfigPath, `[projects."${PROJECT}"]\n`)
    let ledgerWhenSystemPublished: Record<string, unknown> | null = null
    beforePublish.run = (configPath) => {
      if (configPath === managedConfigPath && ledgerWhenSystemPublished === null) {
        writeFileSync(managedConfigPath, 'model = "gpt-5"\n')
      }
      if (configPath === systemConfigPath) {
        ledgerWhenSystemPublished = readLedger()
      }
    }

    await markCodexProjectTrusted(PROJECT, [managedConfigPath, systemConfigPath])

    expect(Object.keys(ledgerWhenSystemPublished ?? {}).sort()).toEqual(
      [managedConfigPath, systemConfigPath].sort()
    )
    expect(readFileSync(managedConfigPath, 'utf-8')).toBe(
      `model = "gpt-5"\n\n[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
    )
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the records of configs written before a later config fails to publish',
    async () => {
      writeFileSync(systemConfigPath, 'model = "o3"\n')
      const systemHome = join(systemConfigPath, '..')
      chmodSync(systemHome, 0o500)
      try {
        await expect(
          markCodexProjectTrusted(PROJECT, [managedConfigPath, systemConfigPath])
        ).rejects.toThrow()
        expect(readFileSync(systemConfigPath, 'utf-8')).toBe('model = "o3"\n')
        expect(readdirSync(systemHome)).toEqual(['config.toml'])
      } finally {
        chmodSync(systemHome, 0o700)
      }
      expect(Object.keys(readLedger())).toEqual([managedConfigPath])

      await removeOrcaCreatedProjectTrustEntries(PROJECT)
      expect(readFileSync(managedConfigPath, 'utf-8')).not.toContain(`[projects."${PROJECT}"]`)
    }
  )
})
