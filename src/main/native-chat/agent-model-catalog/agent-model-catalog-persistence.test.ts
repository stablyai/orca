import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commitGitHubCacheRows } from '../../persistence/loading-store/github-cache/github-cache-writer-commit'
import { agentModelCatalogEntry, type AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { catalogRowKey, encodeCatalogRow } from './agent-model-catalog-row-codec'
import { AgentModelCatalogStore } from './agent-model-catalog-store'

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

  it.each([
    ['nothing else changed', undefined, ['opus', 'gateway']],
    ['the account changed', 'expireAgent', ['opus']],
    ['the command changed', 'expireScopes', ['opus']]
  ] as const)(
    'answers a signed-out Claude check after a restart when %s',
    async (_name, notice, expected) => {
      const dir = tempDir()
      const listing = (ids: string[]) => ({
        models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] })),
        origin: 'probe' as const,
        complete: true
      })
      const start = async () => {
        const persistence = createAgentModelCatalogFilePersistence(dir)
        const store = new AgentModelCatalogStore({ now: () => 2000 })
        await store.attachPersistence(persistence)
        store.observeInputs('list', 'setup')
        return { persistence, store }
      }
      const first = await start()
      // How a macOS Keychain login reports: saved, never as verified.
      const signedIn = { ...listing(['opus', 'gateway']), canPersistVerification: false as const }
      first.store.recordSuccess('list', 'claude', signedIn, 'discovery')
      await first.persistence.flush()
      if (notice) {
        first.store[notice]('claude')
      }
      await first.persistence.close()

      const second = await start()
      try {
        const signedOut = { reason: 'notSignedIn', account: 'system' } as const
        const check = { ...listing(['opus']), unavailable: signedOut }
        second.store.recordSuccess('list', 'claude', check, 'discovery')
        expect(second.store.get('list')?.models.map(({ id }) => id)).toEqual(expected)
      } finally {
        await second.persistence.close()
      }
    }
  )
})
