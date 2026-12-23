import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectConfig } from '../../../shared/project/project-config-types'
import type { Project } from '../../../shared/project/project-types'
import {
  _resetSecretStoreForTests as resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import { HostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import {
  appSharing,
  deliverSecrets,
  describeAppDelivery,
  withdrawDeliveries
} from './secret-delivery'
import { changeSecretFile, readSecretFile, type SecretFile } from './secret-file'
import { CannotSealError, openSecret, sealSecret, type SecretScope } from './secret-sealing'

const VALUE = 'invented-value-one'
const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

function useSealing(kind: 'os-keychain' | 'host-key', available = true): void {
  const store: SecretStore = {
    isEncryptionAvailable: () => available,
    encryptString: (text: string) => flip(Buffer.from(text)),
    decryptString: (cipher: Buffer) => flip(cipher).toString(),
    describeProtectionGap: () => null,
    describeSealing: () => (kind === 'host-key' ? { kind, warning: '' } : { kind })
  }
  setSecretStore(store)
}

const scope = (orgId: string, part: Partial<SecretScope> = {}): SecretScope => ({
  orgId,
  projectId: null,
  environment: null,
  name: 'API_KEY',
  ...part
})

let folder: string
let path: string
let bindings: HostProjectSecretBindingStore
let configs: Record<string, ProjectConfig>
const project = (id: string, config?: ProjectConfig): Project => ({
  id,
  config,
  displayName: id,
  badgeColor: '',
  sourceRepoIds: [],
  createdAt: 0,
  updatedAt: 0
})
const host = {
  listProjects: () => Object.entries(configs).map(([id, config]) => project(id, config)),
  updateProject: (id: string, { config }: { config?: ProjectConfig }) => {
    configs[id] = config ?? {}
    return project(id, configs[id])
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  folder = await mkdtemp(join(tmpdir(), 'quibo-secrets-'))
  path = join(folder, 'secrets.json')
  bindings = new HostProjectSecretBindingStore(join(folder, 'bindings.json'))
  configs = { shop: {} }
  useSealing('os-keychain')
})
afterEach(async () => {
  vi.useRealTimers()
  resetSecretStoreForTests()
  await rm(folder, { recursive: true })
})

let saves = 0
const keep = async (at: SecretScope, value: string): Promise<void> => {
  const sealed = await sealSecret(at, value)
  await changeSecretFile(async (file, save) => {
    file.secrets = [
      ...file.secrets.filter(({ orgId, name }) => orgId !== at.orgId || name !== at.name),
      { ...at, sealed, revision: `${++saves}`, updatedAt: 1 }
    ]
    await save()
  }, path)
}
const deliver = (
  apps?: SecretFile['apps'],
  orgIds = ['org-a', 'org-b'],
  guardedOrgIds: string[] = []
): Promise<boolean> =>
  changeSecretFile(async (file, save) => {
    file.apps = apps ?? file.apps
    await save()
    return deliverSecrets({ file, save, orgIds, host, bindings, guardedOrgIds })
  }, path)
const resolve = (projectId = 'shop'): Promise<Record<string, string>> =>
  bindings
    .resolveEnv({
      projectId,
      declarations: configs[projectId]?.secretDeclarations ?? [],
      fresh: true
    })
    .then(({ resolvedEnv }) => resolvedEnv)
const ownValue = (literalValue: string): Promise<unknown> =>
  bindings.setBinding({ projectId: 'shop', name: 'API_KEY', kind: 'host-vault', literalValue })

describe('sealing', () => {
  it('round-trips a value and leaves no plain copy in any file', async () => {
    const value = `${VALUE}\nsecond line "é"`
    await keep(scope('org-a'), value)
    await deliver({ 'org-a': ['shop'], 'org-b': [] })
    const [kept] = (await readSecretFile(path)).secrets
    expect(await openSecret(scope('org-a'), kept?.sealed ?? '')).toBe(value)
    expect(await resolve()).toEqual({ API_KEY: value })
    for (const file of [path, join(folder, 'bindings.json')]) {
      const raw = await readFile(file, 'utf8')
      expect(raw).not.toContain(VALUE)
      expect(raw).not.toContain(Buffer.from(VALUE).toString('base64').slice(0, 16))
    }
  })

  it('refuses without sealing by the operating system', async () => {
    useSealing('host-key')
    await expect(sealSecret(scope('org-a'), VALUE)).rejects.toThrow(CannotSealError)
    useSealing('os-keychain', false)
    await expect(sealSecret(scope('org-a'), VALUE)).rejects.toThrow(CannotSealError)
    resetSecretStoreForTests()
    await expect(sealSecret(scope('org-a'), VALUE)).rejects.toThrow(CannotSealError)
  })

  it('does not open a secret moved to another organisation, app or environment', async () => {
    const at = scope('org-a', { projectId: 'shop', environment: 'staging' })
    const sealed = await sealSecret(at, VALUE)
    for (const other of [
      { ...at, orgId: 'org-b' },
      { ...at, projectId: 'site' },
      { ...at, environment: 'production' as const },
      { ...at, name: 'OTHER' }
    ]) {
      await expect(openSecret(other, sealed)).rejects.toThrow(/does not belong/)
    }
  })
})

describe('delivery', () => {
  it('gives an app the values of its own organisation only', async () => {
    configs = { shop: {}, site: {} }
    await keep(scope('org-a'), 'value-a')
    await keep(scope('org-b'), 'value-b')
    await deliver({ 'org-a': ['shop'], 'org-b': ['site'] })
    expect(await resolve('shop')).toEqual({ API_KEY: 'value-a' })
    expect(await resolve('site')).toEqual({ API_KEY: 'value-b' })
  })

  it('gives nothing while the app may belong to more than one organisation', async () => {
    await keep(scope('org-a'), VALUE)
    await deliver({ 'org-a': ['shop'] })
    expect(await resolve()).toEqual({})
    await deliver({ 'org-a': ['shop'], 'org-b': [] })
    expect(await resolve()).toEqual({ API_KEY: VALUE })
    await deliver({ 'org-a': ['shop'], 'org-b': ['shop'] })
    expect(await resolve()).toEqual({})
    expect(configs.shop?.secretDeclarations).toEqual([])
    const file = await readSecretFile(path)
    expect(appSharing(file, ['org-a', 'org-b'], 'org-a', 'shop')).toBe('several-organisations')
  })

  it('never gives Staging or Production to an app', async () => {
    await keep(scope('org-a', { projectId: 'shop', environment: 'staging' }), VALUE)
    await keep(scope('org-a', { projectId: 'shop', environment: 'production', name: 'B' }), VALUE)
    await deliver({ 'org-a': ['shop'], 'org-b': [] })
    expect(await bindings.listSummaries('shop')).toEqual([])
    expect(configs.shop).toEqual({})
  })

  it('keeps an app value that was there before, also when the organisation deletes its own', async () => {
    configs.shop = { secretDeclarations: [{ name: 'API_KEY', required: true }] }
    await ownValue('app-value')
    await keep(scope('org-a'), 'org-value')
    await deliver({ 'org-a': ['shop'], 'org-b': [] })
    expect(await resolve()).toEqual({ API_KEY: 'app-value' })
    const file = await readSecretFile(path)
    expect(
      await describeAppDelivery({ file, orgIds: ['org-a'], host, bindings }, 'shop', ['API_KEY'])
    ).toEqual({ overridden: ['API_KEY'], addedNames: [], heldBack: [] })
    await changeSecretFile(async (current, save) => {
      current.secrets = []
      await save()
    }, path)
    await deliver()
    expect(await resolve()).toEqual({ API_KEY: 'app-value' })
    expect(configs.shop?.secretDeclarations).toEqual([{ name: 'API_KEY', required: true }])
  })

  it('lets a later app value win, and falls back when the app deletes it', async () => {
    await keep(scope('org-a'), 'org-value')
    await deliver({ 'org-a': ['shop'], 'org-b': [] })
    vi.setSystemTime(Date.now() + 5)
    await ownValue('app-value')
    await keep(scope('org-a'), 'org-value-2')
    await deliver()
    expect(await resolve()).toEqual({ API_KEY: 'app-value' })
    await bindings.deleteBinding('shop', 'API_KEY')
    await deliver()
    expect(await resolve()).toEqual({ API_KEY: 'org-value-2' })
  })
})

describe('signing out', () => {
  const signOut = (orgIds: string[]): Promise<boolean> =>
    changeSecretFile(
      (file, save) => withdrawDeliveries({ file, save, orgIds, host, bindings }),
      path
    )

  it('takes back the copies of that organisation only, and keeps its secrets sealed', async () => {
    configs = { shop: {}, site: {} }
    await keep(scope('org-a'), 'value-a')
    await keep(scope('org-b'), 'value-b')
    await bindings.setBinding({
      projectId: 'shop',
      name: 'OWN_KEY',
      kind: 'host-vault',
      literalValue: 'app-value'
    })
    configs.shop = { secretDeclarations: [{ name: 'OWN_KEY', required: true }] }
    const apps = { 'org-a': ['shop'], 'org-b': ['site'] }
    await deliver(apps)
    expect(await resolve('shop')).toEqual({ API_KEY: 'value-a', OWN_KEY: 'app-value' })

    expect(await signOut(['org-b'])).toBe(true)
    expect(await resolve('shop')).toEqual({ OWN_KEY: 'app-value' })
    expect(await resolve('site')).toEqual({ API_KEY: 'value-b' })

    // The last one.
    expect(await signOut([])).toBe(true)
    expect(await resolve('site')).toEqual({})
    expect(await resolve('shop')).toEqual({ OWN_KEY: 'app-value' })
    expect(configs.shop?.secretDeclarations).toEqual([{ name: 'OWN_KEY', required: true }])

    const { secrets, deliveries } = await readSecretFile(path)
    expect(deliveries).toEqual([])
    expect(secrets.map(({ orgId }) => orgId).sort()).toEqual(['org-a', 'org-b'])
    await deliver(apps)
    expect(await resolve('shop')).toEqual({ API_KEY: 'value-a', OWN_KEY: 'app-value' })
  })
})

it('never replaces a file it cannot read', async () => {
  await writeFile(path, '{"version":2}')
  await expect(keep(scope('org-a'), VALUE)).rejects.toThrow(/could not be read/)
  expect(await readFile(path, 'utf8')).toBe('{"version":2}')
})

describe('keeping credentials away from agents', () => {
  const apps = { 'org-a': ['shop'], 'org-b': [] }

  it('takes back copies that were given out, and gives them again when it is turned off', async () => {
    await keep(scope('org-a'), VALUE)
    await keep(scope('org-a', { name: 'REGION' }), 'invented-region')
    await deliver(apps)
    expect(await resolve()).toEqual({ API_KEY: VALUE, REGION: 'invented-region' })
    await deliver(apps, undefined, ['org-a'])
    expect(await resolve()).toEqual({ REGION: 'invented-region' })
    expect((await bindings.listSummaries('shop')).map(({ name }) => name)).toEqual(['REGION'])
    const kept = (await readSecretFile(path)).secrets.find(({ name }) => name === 'API_KEY')
    expect(await openSecret(scope('org-a'), kept?.sealed ?? '')).toBe(VALUE)
    await deliver(apps)
    expect(await resolve()).toEqual({ API_KEY: VALUE, REGION: 'invented-region' })
  })

  it("holds back an app's own credential without losing it or its settings", async () => {
    const own = { name: 'API_KEY', required: true, description: 'own' }
    configs.shop = { secretDeclarations: [own, { name: 'REGION' }] }
    await ownValue('app-value')
    await deliver(apps, undefined, ['org-a'])
    await deliver(apps, undefined, ['org-a'])
    expect(configs.shop.secretDeclarations).toEqual([{ name: 'REGION' }])
    expect(await bindings.listSummaries('shop')).toHaveLength(1)
    await deliver(apps)
    expect(configs.shop.secretDeclarations).toEqual([{ name: 'REGION' }, own])
    expect(await resolve()).toEqual({ API_KEY: 'app-value' })
  })

  it('leaves the apps of another organisation alone', async () => {
    configs = { shop: {}, site: {} }
    await keep(scope('org-b'), 'value-b')
    await deliver({ 'org-a': ['shop'], 'org-b': ['site'] }, undefined, ['org-a'])
    expect(await resolve('site')).toEqual({ API_KEY: 'value-b' })
  })
})
