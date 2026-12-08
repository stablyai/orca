import { mkdtemp, mkdir, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { z } from 'zod'
import { expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { knowledgeBindingSchema } from '../../shared/knowledge/knowledge-binding'
import { knowledgePublicationReceiptSchema } from '../../shared/knowledge/knowledge-publication'
import { pinKnowledgeStorageAuthority } from './knowledge-storage-authority'
import type { KnowledgeWorkerClient, KnowledgeInvocationAuthority } from './knowledge-worker-client'

it('fences retained storage authority at the worker boundary after grant, binding or folder identity changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-access-'))
  const folder = join(root, 'vault')
  await mkdir(folder)
  const registryDirectory = join(root, 'registry')
  let worker: KnowledgeWorkerClient | null = null
  let grants: Database.Database | null = null
  try {
    await Promise.all([
      build({
        entryPoints: [resolve('src/main/knowledge/knowledge-worker-client.ts')],
        outfile: join(root, 'knowledge-worker-client.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'silent'
      }),
      build({
        entryPoints: [resolve('src/main/knowledge/knowledge-worker-entry.ts')],
        outfile: join(root, 'knowledge-worker-entry.js'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'silent'
      })
    ])
    const loaded = await import(pathToFileURL(join(root, 'knowledge-worker-client.cjs')).href)
    const running: KnowledgeWorkerClient = new loaded.KnowledgeWorkerClient()
    worker = running
    const target = { worker: running, registryDirectory }
    const operator: KnowledgeInvocationAuthority = {
      audience: { kind: 'operator', botId: 'fixture-bot' },
      writesEnabled: false,
      assertCurrent: () => {}
    }
    const owner: KnowledgeInvocationAuthority = {
      ...operator,
      audience: { kind: 'owner-private', botId: 'fixture-bot', sessionId: 'fixture-owner' },
      writesEnabled: true
    }
    const binding = knowledgeBindingSchema.parse(
      await target.worker.call(
        {
          operation: 'configure',
          registryDirectory,
          input: {
            botId: 'fixture-bot',
            folder,
            expectedRevision: null,
            create: false,
            writesEnabled: true,
            requestId: randomUUID()
          }
        },
        operator
      )
    )
    const status = {
      operation: 'query' as const,
      registryDirectory,
      input: { operation: 'status' as const }
    }
    expect(await target.worker.call(status, owner)).toMatchObject({ folder: binding.folder })
    const catalog = z
      .object({ ontology: z.object({ fingerprint: z.string() }) })
      .parse(await target.worker.call({ operation: 'read', registryDirectory }, owner))
    const saved = knowledgePublicationReceiptSchema.parse(
      await target.worker.call(
        {
          operation: 'savePage',
          registryDirectory,
          input: {
            requestId: randomUUID(),
            expectedVaultId: binding.vaultId,
            expectedOntologyFingerprint: catalog.ontology.fingerprint,
            title: 'Private project',
            type: 'project',
            body: 'PRIVATE_ACCESS_SENTINEL'
          }
        },
        owner
      )
    )
    const item = saved.items?.[0]
    if (!item) {
      throw new Error('Fixture publication has no saved item')
    }
    const location = {
      operation: 'recordLocation' as const,
      registryDirectory,
      input: { id: item.id, expectedHash: item.hash }
    }
    expect(await target.worker.call(location, operator)).toEqual({
      filePath: join(folder, 'private', 'projects', 'private-project.md')
    })
    await expect(target.worker.call(location, owner)).rejects.toThrow('owner’s Orca view')
    await expect(
      target.worker.call(
        { ...location, input: { ...location.input, expectedHash: '0'.repeat(64) } },
        operator
      )
    ).rejects.toThrow('changed or is unavailable')
    const flushOwner = {
      ...owner,
      memoryFlush: { flushId: '123e4567-e89b-42d3-a456-426614174099' }
    }
    await expect(
      target.worker.call(
        {
          operation: 'recover',
          registryDirectory,
          input: {
            operation: 'resume',
            requestId: saved.requestId,
            expectedVaultId: binding.vaultId
          }
        },
        flushOwner
      )
    ).rejects.toThrow('only remember and save_page')
    await expect(
      target.worker.call(
        {
          operation: 'savePage',
          registryDirectory,
          input: {
            expectedVaultId: binding.vaultId,
            expectedOntologyFingerprint: catalog.ontology.fingerprint,
            title: 'Flush page',
            type: 'project',
            body: 'HOST_FLUSH_SENTINEL'
          }
        },
        owner
      )
    ).rejects.toThrow('requires requestId')
    const flushInput = {
      operation: 'savePage' as const,
      registryDirectory,
      input: {
        expectedVaultId: binding.vaultId,
        expectedOntologyFingerprint: catalog.ontology.fingerprint,
        title: 'Flush page',
        type: 'project',
        body: 'HOST_FLUSH_SENTINEL'
      }
    }
    await expect(
      target.worker.call(
        {
          operation: 'mutate',
          registryDirectory,
          input: {
            operation: 'withdraw',
            requestId: '123e4567-e89b-42d3-a456-426614174098',
            expectedVaultId: binding.vaultId,
            expectedOntologyFingerprint: catalog.ontology.fingerprint,
            id: item.id,
            expectedRevision: item.revision,
            expectedHash: item.hash,
            reason: 'Must not broaden flush persistence'
          }
        },
        flushOwner
      )
    ).rejects.toThrow('only remember and save_page')
    const flushed = await target.worker.call(flushInput, flushOwner)
    expect(await target.worker.call(flushInput, flushOwner)).toEqual(flushed)
    grants = new Database(join(registryDirectory, 'registry.sqlite'))
    grants
      .prepare('INSERT INTO conversation_grants VALUES (?,?,?)')
      .run(binding.vaultId, 'fixture-room', 'read')
    const conversation: KnowledgeInvocationAuthority = {
      ...owner,
      audience: {
        kind: 'conversation',
        botId: 'fixture-bot',
        sessionId: '123e4567-e89b-42d3-a456-426614174000',
        sessionKey: 'fixture-room:original-turn'
      }
    }
    expect(await target.worker.call(status, conversation)).not.toHaveProperty('folder')
    const pinned = await pinKnowledgeStorageAuthority(target, conversation)
    expect(pinned.expectedAccess).toEqual({ vaultId: binding.vaultId, revision: 1, grant: 'read' })
    await expect(
      target.worker.call(flushInput, { ...pinned, memoryFlush: flushOwner.memoryFlush })
    ).rejects.toThrow('writes are disabled')
    expect(
      await target.worker.call(
        {
          operation: 'query',
          registryDirectory,
          input: { operation: 'record', id: item.id, offset: 0, maxChars: 12000 }
        },
        pinned
      )
    ).toMatchObject({ record: { body: 'PRIVATE_ACCESS_SENTINEL' } })
    expect(await target.worker.call(status, pinned)).not.toHaveProperty('folder')
    await expect(target.worker.call(location, pinned)).rejects.toThrow('owner’s Orca view')
    grants.prepare('DELETE FROM conversation_grants WHERE vault_id=?').run(binding.vaultId)
    expect(await target.worker.call(status, conversation)).not.toHaveProperty('folder')
    await expect(
      target.worker.call(
        { operation: 'memoryContext', registryDirectory, input: { at: 0, includeIndex: false } },
        { ...pinned, revalidate: undefined }
      )
    ).rejects.toThrow('storage access changed')
    expect(
      await target.worker.call(
        { operation: 'memoryContext', registryDirectory, input: { at: 0, includeIndex: false } },
        conversation
      )
    ).toMatchObject({ privateAccess: false })
    await expect(pinned.revalidate()).rejects.toThrow('storage access changed')
    grants
      .prepare('INSERT INTO conversation_grants VALUES (?,?,?)')
      .run(binding.vaultId, 'fixture-room', 'read')
    await expect(pinned.revalidate()).rejects.toThrow('storage access changed')
    const fresh = await pinKnowledgeStorageAuthority(target, conversation)
    expect(fresh.expectedAccess?.grant).toBe('read')
    const ownerPin = await pinKnowledgeStorageAuthority(target, owner)
    await target.worker.call(
      {
        operation: 'configure',
        registryDirectory,
        input: {
          botId: 'fixture-bot',
          folder,
          expectedRevision: 1,
          create: false,
          writesEnabled: false,
          requestId: randomUUID()
        }
      },
      operator
    )
    await expect(ownerPin.revalidate()).rejects.toThrow('storage access changed')
    const controller = new AbortController()
    const deadlinePin = await pinKnowledgeStorageAuthority(target, {
      ...owner,
      signal: controller.signal
    })
    deadlinePin.signal = undefined
    controller.abort()
    await expect(deadlinePin.revalidate()).resolves.toBeUndefined()
    await rename(folder, join(root, 'replaced-vault'))
    await expect(deadlinePin.revalidate()).rejects.toThrow('storage access changed')
  } finally {
    grants?.close()
    worker?.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
