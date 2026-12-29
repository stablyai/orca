import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commitGitHubCacheRows } from '../../persistence/loading-store/github-cache/github-cache-writer-commit'
import { agentModelCatalogEntry, type AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { catalogRowKey, encodeCatalogRow } from './agent-model-catalog-row-codec'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-model-catalog-'))
  directories.push(directory)
  return directory
}

function makeEntry(
  fingerprint: string,
  modelId: string,
  description?: string
): AgentModelCatalogEntry {
  const entry = agentModelCatalogEntry(
    'claude',
    fingerprint,
    {
      models: [
        {
          id: modelId,
          label: modelId,
          ...(description ? { description } : {}),
          isDefault: true,
          efforts: []
        }
      ],
      origin: 'probe',
      at: 1000,
      complete: true
    },
    null,
    null,
    `stamp-${fingerprint}`,
    undefined,
    1000
  )
  if (!entry) {
    throw new Error(`failed to construct catalog entry ${fingerprint}`)
  }
  return entry
}

describe('agent model catalog off-main persistence', () => {
  it('saves a changed list through the writer while keeping other lists and their order', async () => {
    const dir = tempDir()
    const dbPath = join(dir, 'agent-model-catalog.db')
    const a = makeEntry('fp-a', 'model-a')
    const b = makeEntry('fp-b', 'model-b-1')
    const c = makeEntry('fp-c', 'model-c')
    const bUpdated = makeEntry('fp-b', 'model-b-2')

    const emptyPatch = commitGitHubCacheRows({
      id: 1,
      kind: 'row-cache',
      path: dbPath,
      schemaVersion: 3,
      changes: [[catalogRowKey(bUpdated), (await encodeCatalogRow(bUpdated)).json]],
      reinsertKeys: [catalogRowKey(bUpdated)]
    })
    expect(emptyPatch).toEqual({ id: 1, ok: true, needsFullRows: true })

    const first = createAgentModelCatalogFilePersistence(dir)
    first.save(() => [a, b, c], [b])
    await first.flush()
    await first.close()

    const patchResult = commitGitHubCacheRows({
      id: 2,
      kind: 'row-cache',
      path: dbPath,
      schemaVersion: 3,
      changes: [[catalogRowKey(bUpdated), (await encodeCatalogRow(bUpdated)).json]],
      reinsertKeys: [catalogRowKey(bUpdated)]
    })
    expect(patchResult).toEqual({ id: 2, ok: true })

    const reopened = createAgentModelCatalogFilePersistence(dir)
    try {
      const loaded = await reopened.load()
      expect(loaded.map((entry) => [entry.fingerprint, entry.models[0]?.id])).toEqual([
        ['fp-a', 'model-a'],
        ['fp-c', 'model-c'],
        ['fp-b', 'model-b-2']
      ])
    } finally {
      await reopened.close()
    }
  })

  it('waits for an in-flight legacy import before flushing a concurrent save so both survive', async () => {
    const dir = tempDir()
    const legacyPath = join(dir, 'agent-model-catalog.json')
    // Exceed MIN_COMPRESS_BYTES so encodeCatalogRow yields asynchronously during the import.
    const legacyEntry = makeEntry('fp-legacy', 'model-legacy', 'x'.repeat(800))
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 3,
        entries: [
          {
            agent: legacyEntry.agent,
            fingerprint: legacyEntry.fingerprint,
            discovered: legacyEntry.discovered,
            live: null,
            inputStamp: legacyEntry.inputStamp,
            verifiedAt: legacyEntry.verifiedAt
          }
        ]
      })
    )

    const store = new AgentModelCatalogStore({ now: () => 2000 })
    const persistence = createAgentModelCatalogFilePersistence(dir)
    try {
      const attaching = store.attachPersistence(persistence)
      store.recordSuccess(
        'fp-live',
        'claude',
        {
          models: [{ id: 'model-live', label: 'model-live', isDefault: true, efforts: [] }],
          origin: 'probe',
          complete: true
        },
        'discovery'
      )
      const flushing = persistence.flush()
      await Promise.all([attaching, flushing])
    } finally {
      await persistence.close()
    }

    expect(existsSync(legacyPath)).toBe(false)
    const reopened = createAgentModelCatalogFilePersistence(dir)
    try {
      const loaded = await reopened.load()
      expect(loaded.map((entry) => [entry.fingerprint, entry.models[0]?.id])).toEqual([
        ['fp-legacy', 'model-legacy'],
        ['fp-live', 'model-live']
      ])
    } finally {
      await reopened.close()
    }
  })

  const listing = (ids: string[]) => ({
    models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] })),
    origin: 'probe' as const,
    complete: true
  })
  const unavailable = { reason: 'notSignedIn', account: 'system' } as const
  const start = async (dir: string) => {
    const persistence = createAgentModelCatalogFilePersistence(dir)
    const store = new AgentModelCatalogStore({ now: () => 2000 })
    await store.attachPersistence(persistence)
    store.observeInputs('list', 'setup')
    const check = (success: AgentModelCatalogSuccess) => {
      store.recordSuccess('list', 'claude', success, 'discovery')
      return store.get('list')?.models.map(({ id }) => id)
    }
    return { persistence, store, check }
  }

  it.each(['chat', 'probe'])('retires a saved %s default on edit', async (source) => {
    const dir = tempDir()
    const { store, persistence } = await start(dir)
    try {
      const probe = { ...listing(['blue']), configured: { model: 'blue' } }
      store.recordSuccess('list', 'muse', { models: probe.models, origin: 'live-session' }, 'live')
      store.recordConfiguredDefault('list', { modelId: 'blue', effort: 'high' })
      if (source === 'probe') {
        store.recordSuccess('list', 'muse', probe, 'discovery')
      }
      expect(store.get('list')?.configured?.effort).toBe('high')
    } finally {
      await persistence.close()
    }

    const restored = new AgentModelCatalogStore()
    restored.observeInputs('list', 'changed')
    const second = createAgentModelCatalogFilePersistence(dir)
    await restored.attachPersistence(second).finally(() => second.close())
    expect(restored.get('list')?.configured).toBeNull()
    const reopened = createAgentModelCatalogFilePersistence(dir)
    const [saved] = await reopened.load().finally(() => reopened.close())
    expect(saved?.configured).toBeNull()
    expect(saved?.models.map((row) => [row.id, row.isDefault])).toEqual([['blue', false]])
  })

  it.each([
    ['nothing else changed', undefined, ['opus', 'gateway']],
    ['the account settings changed', 'expireScopes', ['opus']],
    ['the command changed', 'expireAgent', ['opus']]
  ] as const)(
    'answers a signed-out Claude check after a restart when %s',
    async (_name, notice, expected) => {
      const dir = tempDir()
      const first = await start(dir)
      // How a macOS Keychain login reports: saved, never as verified.
      first.check({ ...listing(['opus', 'gateway']), canPersistVerification: false })
      await first.persistence.flush()
      if (notice) {
        first.store[notice]('claude')
      }
      await first.persistence.close()

      const second = await start(dir)
      try {
        expect(second.check({ ...listing(['opus']), unavailable })).toEqual(expected)
        expect(second.check({ ...listing(['opus', 'newer']), unavailable })).toEqual([
          'opus',
          'newer'
        ])
      } finally {
        await second.persistence.close()
      }
    }
  )

  it('reopens with the signed-out reason a half-finished Claude check changed, still due for a check', async () => {
    const dir = tempDir()
    const halfFinished = { ...listing(['opus']), complete: false }
    const first = await start(dir)
    first.check(listing(['opus', 'gateway']))
    await first.persistence.flush()
    first.check({ ...halfFinished, unavailable })
    await first.persistence.close()

    const signedOut = await start(dir)
    expect(signedOut.store.get('list')?.unavailable).toBe(true)
    signedOut.check(halfFinished)
    await signedOut.persistence.close()

    const signedIn = await start(dir)
    try {
      expect(signedIn.store.get('list')?.unavailable).toBeUndefined()
      expect(signedIn.store.probeDue('list')).toBe(true)
      expect(signedIn.check({ ...listing(['opus']), unavailable })).toEqual(['opus', 'gateway'])
      expect(signedIn.check({ ...listing(['opus', 'newer']), unavailable })).toEqual([
        'opus',
        'newer'
      ])
    } finally {
      await signedIn.persistence.close()
    }
  })
})

it('keeps Hermes models across a short background listing and restart, but not a setup change', async () => {
  const dir = tempDir()
  let now = 1_000
  const open = async () => {
    const persistence = createAgentModelCatalogFilePersistence(dir)
    const store = new AgentModelCatalogStore({ now: () => now })
    await store.attachPersistence(persistence)
    store.observeInputs('picker', 'setup')
    return { store, persistence }
  }
  const list = (...ids: string[]): AgentModelCatalogSuccess => ({
    models: ids.map((id, i) => ({ id, label: id, isDefault: i === 0, efforts: [] })),
    origin: 'probe'
  })
  const first = await open()
  try {
    first.store.recordSuccess('picker', 'hermes', list('one'), 'discovery')
    now += 51 * 60_000
    expect(first.store.probeDue('picker')).toBe(true)
    await first.store.refresh('picker', 'hermes', async () => list('one', 'two'))
    first.store.recordSuccess(
      'picker',
      'hermes',
      { ...list('one', 'two', 'three'), origin: 'live-session' },
      'live'
    )
    now += 51 * 60_000
    await first.store.refresh('picker', 'hermes', async () => list('two', 'four'))
    await first.persistence.flush()
  } finally {
    await first.persistence.close()
  }

  const { store, persistence } = await open()
  try {
    const ids = () => store.get('picker')?.models.map((m) => m.id)
    expect(ids()).toEqual(['two', 'four', 'one', 'three'])
    expect(
      store
        .get('picker')
        ?.models.filter((m) => m.isDefault)
        .map((m) => m.id)
    ).toEqual(['two'])
    expect(store.get('picker')?.verifiedAt).toBeUndefined()
    expect(store.probeDue('picker')).toBe(true)
    await store.refresh('picker', 'hermes', async () => list('two', 'four', 'one', 'three'))
    expect(store.probeDue('picker')).toBe(false)
    now += 15 * 60_000
    const unavailable = async () => {
      throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
    }
    await store.refresh('picker', 'hermes', unavailable)
    now += 31_000
    expect(store.probeDue('picker')).toBe(false)
    store.recordSuccess(
      'picker',
      'hermes',
      { ...list('four', 'live-only'), origin: 'live-session' },
      'live'
    )
    store.recordConfiguredDefault('picker', { modelId: 'four' })
    expect(store.get('picker')?.inputStamp).toBeUndefined()
    now += 15 * 60_000 - 31_000
    await store.refresh('picker', 'hermes', async () => list('four'))
    expect(store.get('picker')?.discovered?.models.map((model) => model.id)).toEqual([
      'four',
      'live-only',
      'two',
      'one',
      'three'
    ])
    await persistence.flush()
    const restart = await open()
    try {
      expect(restart.store.get('picker')?.models).toHaveLength(5)
      expect(restart.store.get('picker')?.verifiedAt).toBeUndefined()
      expect(restart.store.probeDue('picker')).toBe(true)
    } finally {
      await restart.persistence.close()
    }
    now += 15 * 60_000
    await store.refresh('picker', 'hermes', unavailable)
    store.observeInputs('picker', 'new setup')
    expect(store.probeDue('picker')).toBe(true)
    await store.refresh('picker', 'hermes', async () => list('four'))
    expect(ids()).toEqual(['four'])
  } finally {
    await persistence.close()
  }
})
