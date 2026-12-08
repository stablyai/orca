import { join } from 'node:path'
import { expect, it } from 'vitest'
import SyncDatabase from '../../../main/sqlite/sync-database'
import { KnowledgeRegistry } from './knowledge-registry'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('upgrades registry history once and never recreates missing upgraded maintenance state', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const path = join(fixture.registry.directory, 'registry.sqlite')
  try {
    const before = fixture.registry.binding('garden-bot')
    let raw = new SyncDatabase(path, { fileMustExist: true })
    raw.exec('DROP TABLE knowledge_maintenance; UPDATE registry_identity SET version=1;')
    raw.close()
    const upgraded = await KnowledgeRegistry.open(fixture.registry.directory)
    if (!upgraded) {
      throw new Error('Fixture registry did not reopen')
    }
    const state = {
      cron: '30 3 * * *',
      timezone: 'UTC',
      nextSlot: 1_800_000_000_000,
      running: null,
      last: null
    }
    try {
      expect(upgraded.binding('garden-bot')).toEqual(before)
      expect(upgraded.maintenance.read()).toBeNull()
      upgraded.maintenance.write(state)
    } finally {
      upgraded.close()
    }
    const reopened = await KnowledgeRegistry.open(fixture.registry.directory)
    try {
      expect(reopened!.maintenance.read()).toEqual(state)
    } finally {
      reopened?.close()
    }
    raw = new SyncDatabase(path, { fileMustExist: true })
    expect(raw.prepare('SELECT version FROM registry_identity').get()?.version).toBe(2)
    raw.exec('DELETE FROM knowledge_maintenance')
    const missingRow = await KnowledgeRegistry.open(fixture.registry.directory)
    try {
      expect(() => missingRow!.maintenance.read()).toThrow('state disappeared')
      expect(() => missingRow!.maintenance.write(state)).toThrow('state disappeared')
      expect(raw.prepare('SELECT singleton FROM knowledge_maintenance').get()).toBeUndefined()
    } finally {
      missingRow?.close()
    }
    raw.exec('DROP TABLE knowledge_maintenance')
    raw.close()
    await expect(KnowledgeRegistry.open(fixture.registry.directory)).rejects.toThrow(
      'knowledge_maintenance'
    )
    raw = new SyncDatabase(path, { fileMustExist: true })
    try {
      expect(
        raw.prepare("SELECT name FROM sqlite_master WHERE name='knowledge_maintenance'").get()
      ).toBeUndefined()
    } finally {
      raw.close()
    }
  } finally {
    await fixture.close()
  }
})
