import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'
import { runKnowledgeMaintenance } from './knowledge-maintenance'
import { withFileTransactionLock } from '../../../main/filesystem/file-transaction-lock'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'

it('excludes concurrent passes and recovers interrupted publications after the restart grace period', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const bootedAt = Date.parse('2026-12-07T10:00:00.000Z')
  const due = Date.parse('2026-12-07T11:30:00.000Z')
  const input = {
    cron: '30 3 * * *',
    timezone: 'America/Los_Angeles',
    botIds: ['garden-bot'],
    now: bootedAt,
    bootedAt
  }
  try {
    const receipt = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Seeded owner conversation',
        excerpt: 'Prefer Community garden.',
        items: [
          {
            text: 'Prefer Community garden.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          }
        ]
      }),
      fixture.access
    )
    const claim = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === receipt.items![0]!.id
    )!
    const entity = await fixture.page('Community garden')
    expect(await runKnowledgeMaintenance(fixture.registry, input, () => {})).toMatchObject({
      state: 'waiting',
      nextSlot: due
    })
    await withFileTransactionLock(join(fixture.registry.directory, 'maintenance'), async () => {
      expect(
        await runKnowledgeMaintenance(fixture.registry, { ...input, now: due }, () => {})
      ).toMatchObject({ state: 'busy' })
    })
    expect(fixture.registry.maintenance.read()!.running).toBeNull()
    const path = join(fixture.folder, 'private', claim.path)
    const before = await readFile(path, 'utf8')
    await expect(
      runKnowledgeMaintenance(fixture.registry, { ...input, now: due }, () => {
        if (readFileSync(path, 'utf8') !== before) {
          throw new Error('Fixture maintenance revoked after install')
        }
      })
    ).rejects.toThrow('revoked after install')
    expect(fixture.registry.maintenance.read()!.running).toMatchObject({
      slot: due,
      targets: [{ botId: 'garden-bot' }]
    })
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog returned')
    await fixture.reopen()
    const restartAt = due + 10_000
    expect(
      await runKnowledgeMaintenance(
        fixture.registry,
        { ...input, now: restartAt, bootedAt: restartAt },
        () => {}
      )
    ).toMatchObject({ state: 'waiting', wakeAt: restartAt + 60_000 })
    await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog returned')
    expect(
      await runKnowledgeMaintenance(
        fixture.registry,
        { ...input, now: restartAt + 60_000, bootedAt: restartAt },
        () => {}
      )
    ).toMatchObject({ state: 'completed' })
    expect(fixture.registry.maintenance.read()!.last).toMatchObject({
      recovered: true,
      results: [{ state: 'completed', resumed: 1 }]
    })
    const restored = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === claim.metadata.id
    )!
    expect(restored.metadata.revision).toBe(2)
    expect(restored.metadata.entities).toEqual([entity.metadata.id])
    expect(restored.body).toBe(claim.body)
    expect(restored.metadata.evidence).toEqual(claim.metadata.evidence)
    const checkpoint = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    expect(
      await runKnowledgeMaintenance(
        fixture.registry,
        { ...input, now: restartAt + 61_000, bootedAt: restartAt },
        () => {}
      )
    ).toMatchObject({ state: 'waiting' })
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(checkpoint)

    const secondReceipt = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Second seeded conversation',
        excerpt: 'Community garden remains preferred.',
        items: [
          {
            text: 'Community garden remains preferred.',
            kind: 'preference',
            origin: 'user_belief',
            infer_subject: false
          }
        ]
      }),
      fixture.access
    )
    const second = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === secondReceipt.items![0]!.id
    )!
    const secondPath = join(fixture.folder, 'private', second.path)
    const originalSecond = await readFile(secondPath, 'utf8')
    const nextDue = Date.parse('2026-12-08T11:30:00.000Z')
    await expect(
      runKnowledgeMaintenance(fixture.registry, { ...input, now: nextDue }, () => {
        if (readFileSync(secondPath, 'utf8') !== originalSecond) {
          throw new Error('Fixture utility worker interrupted after install')
        }
      })
    ).rejects.toThrow('utility worker interrupted')
    expect(fixture.registry.maintenance.read()!.running!.targets[0]!.pending).toBe(true)
    await fixture.reopen()
    expect(
      await runKnowledgeMaintenance(fixture.registry, { ...input, now: nextDue + 1_000 }, () => {})
    ).toMatchObject({ state: 'completed' })
    expect(fixture.registry.maintenance.read()!.last).toMatchObject({
      recovered: true,
      results: [{ resumed: 1 }]
    })
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === second.metadata.id
      )!.metadata.revision
    ).toBe(2)
  } finally {
    await fixture.close()
  }
})
