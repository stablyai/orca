import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { z } from 'zod'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { KnowledgeWorkerService } from './knowledge-worker-service'
import { knowledgeBindingSchema } from '../../../shared/knowledge/knowledge-binding'
import { knowledgeAccessStampSchema } from '../../../shared/knowledge/knowledge-access'
import type { KnowledgeWorkerAuthority } from '../../../shared/knowledge/knowledge-worker-protocol'

it('pins a file transfer to its original grant before its first byte and throughout the durable upload instead of silently changing partitions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-source-grant-'))
  const registryDirectory = join(directory, 'registry')
  const folder = join(directory, 'vault')
  const service = new KnowledgeWorkerService()
  let registry: SyncDatabase | undefined
  try {
    await mkdir(folder)
    const base = {
      registryDirectory,
      authority: {
        audience: { kind: 'operator' as const, botId: 'fixture' },
        revocation: new SharedArrayBuffer(4),
        writesEnabled: false
      }
    }
    const binding = knowledgeBindingSchema.parse(
      await service.handle({
        ...base,
        id: 1,
        operation: 'configure',
        input: {
          botId: 'fixture',
          folder,
          expectedRevision: null,
          create: false,
          writesEnabled: true,
          requestId: randomUUID()
        }
      })
    )
    registry = new SyncDatabase(join(registryDirectory, 'registry.sqlite'), { fileMustExist: true })
    const authority: KnowledgeWorkerAuthority = {
      revocation: new SharedArrayBuffer(4),
      writesEnabled: true,
      audience: {
        kind: 'conversation',
        botId: 'fixture',
        sessionId: '123e4567-e89b-42d3-a456-426614174000',
        sessionKey: 'fixture:topic'
      }
    }
    registry
      .prepare('INSERT INTO conversation_grants VALUES (?,?,?)')
      .run(binding.vaultId, 'fixture', 'read-and-save')
    const auth = z.object({ access: knowledgeAccessStampSchema, writesEnabled: z.boolean() }).parse(
      await service.handle({
        registryDirectory,
        authority,
        id: 2,
        operation: 'fileAuthorization'
      })
    )
    const access = knowledgeAccessStampSchema.parse(auth.access)
    expect(access.grant).toBe('read-and-save')
    expect(auth.writesEnabled).toBe(true)
    const input = {
      requestId: randomUUID(),
      expectedVaultId: binding.vaultId,
      filename: 'source.txt',
      attribution: 'Seeded source',
      offset: 0,
      bytesBase64: 'YQ==',
      final: false
    }
    registry.prepare('DELETE FROM conversation_grants WHERE vault_id=?').run(binding.vaultId)
    await expect(
      service.handle({
        registryDirectory,
        authority,
        id: 3,
        operation: 'attachPinned',
        input,
        access
      })
    ).rejects.toThrow('access changed')
    registry
      .prepare('INSERT INTO conversation_grants VALUES (?,?,?)')
      .run(binding.vaultId, 'fixture', 'read-and-save')
    expect(
      await service.handle({
        registryDirectory,
        authority,
        id: 4,
        operation: 'attachPinned',
        input,
        access
      })
    ).toMatchObject({ state: 'uploading', nextOffset: 1 })
    registry.prepare('DELETE FROM conversation_grants WHERE vault_id=?').run(binding.vaultId)
    const final = { ...input, offset: 1, bytesBase64: '', final: true }
    await expect(
      service.handle({
        registryDirectory,
        authority,
        id: 5,
        operation: 'attachPinned',
        input: final,
        access
      })
    ).rejects.toThrow('access changed')
    await expect(
      service.handle({ registryDirectory, authority, id: 6, operation: 'attach', input: final })
    ).rejects.toThrow('authority')
  } finally {
    registry?.close()
    service.close()
    await rm(directory, { recursive: true, force: true })
  }
})
