import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

import { API_KEY_ENVELOPE_PREFIX, getZcodePlanApiKeyPath } from './zcode-plan-api-key-store'
import {
  assertZcodePlanOpensHere,
  getZcodePlanCredentialsStatus,
  removeZcodePlanCredential,
  saveZcodePlanCredential
} from './zcode-plan-credential-commands'
import { setZcodePlanLegacySiteResolver } from './zcode-plan-legacy-site'
import {
  getZcodePlanListPath,
  hasZcodePlans,
  LEGACY_ZCODE_PLAN_ID,
  readZcodePlanCredentials,
  removeZcodePlan,
  saveZcodePlan,
  selectPrimaryZcodePlan,
  summarizeZcodePlans
} from './zcode-plan-list-store'

describe('zcode-plan-list-store', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-zcode-plans-'))
    setZcodePlanLegacySiteResolver(() => 'zai')
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
        const text = ciphertext.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    setZcodePlanLegacySiteResolver(() => 'zai')
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('quarantines a malformed list and recovers onto the legacy key', async () => {
    const path = getZcodePlanListPath()
    mkdirSync(dirname(path), { recursive: true })
    const malformed = JSON.stringify({ version: 1, plans: [{ id: 'broken' }] })
    writeFileSync(path, malformed)
    writeFileSync(
      getZcodePlanApiKeyPath(),
      `${API_KEY_ENVELOPE_PREFIX}encrypted:${Buffer.from('sealed:sk-legacy-recovered', 'utf8').toString('base64')}`,
      'utf8'
    )

    expect(await readZcodePlanCredentials()).toEqual([
      {
        id: LEGACY_ZCODE_PLAN_ID,
        label: 'GLM Coding Plan',
        site: 'zai',
        apiKey: 'sk-legacy-recovered',
        error: null
      }
    ])
    expect(existsSync(path)).toBe(false)
    const quarantined = () =>
      readdirSync(dirname(path)).filter((name) => name.startsWith(`${basename(path)}.corrupt-`))
    expect(quarantined()).toHaveLength(1)
    const firstBackup = join(dirname(path), quarantined()[0])
    expect(readFileSync(firstBackup, 'utf8')).toBe(malformed)

    // A second malformed read must quarantine aside, never overwrite the first backup's bytes.
    writeFileSync(path, '{"version":2,')
    expect(await readZcodePlanCredentials()).toEqual([
      {
        id: LEGACY_ZCODE_PLAN_ID,
        label: 'GLM Coding Plan',
        site: 'zai',
        apiKey: 'sk-legacy-recovered',
        error: null
      }
    ])
    expect(quarantined()).toHaveLength(2)
    expect(readFileSync(firstBackup, 'utf8')).toBe(malformed)
  })

  it('migrates legacy single-key + site losslessly, preserves legacy file until replaced, and round-trips multiple plans', async () => {
    setZcodePlanLegacySiteResolver(() => 'bigmodel')
    const legacyPath = getZcodePlanApiKeyPath()
    mkdirSync(dirname(legacyPath), { recursive: true })
    const legacyEnvelope = `${API_KEY_ENVELOPE_PREFIX}encrypted:${Buffer.from('sealed:sk-legacy-cn', 'utf8').toString('base64')}`
    writeFileSync(legacyPath, legacyEnvelope, 'utf8')

    expect(await hasZcodePlans()).toBe(true)
    expect(await readZcodePlanCredentials()).toEqual([
      {
        id: LEGACY_ZCODE_PLAN_ID,
        label: 'GLM Coding Plan',
        site: 'bigmodel',
        apiKey: 'sk-legacy-cn',
        error: null
      }
    ])
    expect(existsSync(getZcodePlanListPath())).toBe(false)
    expect(existsSync(legacyPath)).toBe(true)

    // Adding a second plan and renaming the legacy plan must not retire or re-seal the legacy file.
    const secondId = await saveZcodePlan({
      label: 'Work Z.AI',
      site: 'zai',
      apiKey: 'sk-work-zai'
    })
    await saveZcodePlan({ id: LEGACY_ZCODE_PLAN_ID, label: 'Personal CN' })
    expect(existsSync(legacyPath)).toBe(true)
    expect(readFileSync(legacyPath, 'utf8').trim()).toBe(legacyEnvelope)
    expect(JSON.parse(readFileSync(getZcodePlanListPath(), 'utf8')).plans[0].apiKey).toBe(
      legacyEnvelope
    )

    // Replacing the legacy plan's key rotates its id and retires the legacy file without resurrecting it later.
    const rotatedId = await saveZcodePlan({
      id: LEGACY_ZCODE_PLAN_ID,
      apiKey: 'sk-personal-rotated'
    })
    expect(rotatedId).not.toBe(LEGACY_ZCODE_PLAN_ID)
    expect(existsSync(legacyPath)).toBe(false)
    expect(await readZcodePlanCredentials()).toEqual([
      {
        id: rotatedId,
        label: 'Personal CN',
        site: 'bigmodel',
        apiKey: 'sk-personal-rotated',
        error: null
      },
      {
        id: secondId,
        label: 'Work Z.AI',
        site: 'zai',
        apiKey: 'sk-work-zai',
        error: null
      }
    ])

    await removeZcodePlan(rotatedId)
    await removeZcodePlan(secondId)
    expect(await hasZcodePlans()).toBe(false)
    expect(await summarizeZcodePlans()).toEqual([])
  })

  it('flags a foreign-sealed plan as sealed-elsewhere, blocks paired overwrite, and allows local replacement', async () => {
    const legacyPath = getZcodePlanApiKeyPath()
    mkdirSync(dirname(legacyPath), { recursive: true })
    writeFileSync(
      legacyPath,
      `${API_KEY_ENVELOPE_PREFIX}encrypted:${Buffer.from('other-app-seal', 'utf8').toString('base64')}`,
      'utf8'
    )

    const initialStatus = await getZcodePlanCredentialsStatus()
    expect(initialStatus).toMatchObject({
      apiKeyConfigured: true,
      apiKeyProtection: 'sealed',
      apiKeyUnreadable: 'sealed-elsewhere',
      plans: [
        {
          id: LEGACY_ZCODE_PLAN_ID,
          label: 'GLM Coding Plan',
          site: 'zai',
          protection: 'sealed',
          unreadable: 'sealed-elsewhere'
        }
      ]
    })

    await expect(assertZcodePlanOpensHere(LEGACY_ZCODE_PLAN_ID)).rejects.toThrow(
      'The GLM Coding Plan API key on this computer was saved by another Orca app here, which this one cannot read. Change it in that app, or forget it here first.'
    )

    const replaced = await saveZcodePlanCredential(null, {
      id: LEGACY_ZCODE_PLAN_ID,
      label: 'Local Primary',
      site: 'bigmodel',
      apiKey: 'sk-local-fresh'
    })
    expect(replaced.apiKeyUnreadable).toBeUndefined()
    expect(replaced.plans).toHaveLength(1)
    expect(replaced.plans?.[0]).toMatchObject({
      label: 'Local Primary',
      site: 'bigmodel',
      protection: 'sealed'
    })
    expect((await readZcodePlanCredentials())[0]?.apiKey).toBe('sk-local-fresh')
  })

  it('prevents ID-less saves and retried clears from changing a promoted plan', async () => {
    await saveZcodePlanCredential(null, { apiKey: 'first' }, 'primary')
    const second = await saveZcodePlan({ apiKey: 'second', site: 'bigmodel' })
    await selectPrimaryZcodePlan(second)
    await expect(
      saveZcodePlanCredential(null, { apiKey: 'replacement' }, 'primary', { requireOpenSeal: true })
    ).rejects.toThrow('by ID')
    await removeZcodePlan(LEGACY_ZCODE_PLAN_ID)
    await expect(removeZcodePlanCredential(null, undefined, 'primary')).rejects.toThrow('by ID')
    expect(await readZcodePlanCredentials()).toMatchObject([
      { id: second, apiKey: 'second', site: 'bigmodel' }
    ])
  })

  it('promotes a selected plan without changing its credentials or the remaining order', async () => {
    const firstId = await saveZcodePlan({ label: 'First', apiKey: 'sk-first' })
    const secondId = await saveZcodePlan({ label: 'Second', site: 'bigmodel', apiKey: 'sk-second' })

    await selectPrimaryZcodePlan(secondId)

    expect(await readZcodePlanCredentials()).toEqual([
      { id: secondId, label: 'Second', site: 'bigmodel', apiKey: 'sk-second', error: null },
      { id: firstId, label: 'First', site: 'zai', apiKey: 'sk-first', error: null }
    ])
  })
})
