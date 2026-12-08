import { mkdir, rm, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeMaintenanceStore } from './knowledge-maintenance-targets'
import { runKnowledgeMaintenance } from './knowledge-maintenance'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'

it('persists host-zone slots, visits all writable registered partitions, and isolates failed stores', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const bootedAt = Date.parse('2026-12-07T10:00:00.000Z')
  const due = Date.parse('2026-12-07T11:30:00.000Z')
  const botIds = ['a-missing', 'garden-bot', 'z-ready', 'zz-alias', 'readonly', 'never-configured']
  const input = {
    cron: '30 3 * * *',
    timezone: 'America/Los_Angeles',
    botIds,
    now: bootedAt,
    bootedAt
  }
  const tick = (now: number, boot = bootedAt) =>
    runKnowledgeMaintenance(fixture.registry, { ...input, now, bootedAt: boot }, () => {})
  const seed = async (botId: string) => {
    const folder = join(dirname(fixture.folder), botId)
    await mkdir(folder)
    const configured = await fixture.registry.configure({
      botId,
      folder,
      create: false,
      writesEnabled: true,
      expectedRevision: null,
      requestId: randomUUID()
    })
    const { store } = await openKnowledgeMaintenanceStore(fixture.registry, configured.binding)
    try {
      const ontology = (await store.read(fixture.access)).ontology!.fingerprint
      const fence = () => ({
        requestId: randomUUID(),
        expectedVaultId: configured.binding.vaultId,
        expectedOntologyFingerprint: ontology
      })
      const remembered = await store.remember(
        knowledgeRememberSchema.parse({
          attribution: 'Seeded owner conversation',
          excerpt: 'Prefer Community garden in spring.',
          items: [
            {
              text: 'Prefer Community garden in spring.',
              kind: 'preference',
              origin: 'user_belief',
              infer_subject: false
            }
          ]
        }),
        fixture.access
      )
      await store.savePage(
        { ...fence(), title: 'Community garden', type: 'project', body: 'Current explanation.' },
        fixture.access
      )
      fixture.registry.ready(configured.binding.vaultId)
      return { folder, configured, claimId: remembered.items![0]!.id }
    } finally {
      store.close()
    }
  }
  try {
    const missing = await seed('a-missing')
    const ready = await seed('z-ready')
    const readonly = await seed('readonly')
    await fixture.registry.configure({
      botId: 'readonly',
      folder: readonly.folder,
      create: false,
      writesEnabled: false,
      expectedRevision: 1,
      requestId: randomUUID()
    })
    await rm(missing.folder, { recursive: true })
    const privateClaim = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Seeded private conversation',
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
    await fixture.page('Community garden')
    const conversation = {
      ...fixture.access,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '10000000-0000-4000-8000-000000000001'
      }
    }
    const conversationClaim = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Seeded conversation partition',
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
      conversation
    )
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        title: 'Community garden',
        type: 'project',
        body: 'Separate conversation explanation.'
      },
      conversation
    )
    await fixture.registry.configure({
      botId: 'zz-alias',
      folder: fixture.folder,
      create: false,
      writesEnabled: true,
      expectedRevision: null,
      requestId: randomUUID()
    })
    expect(await tick(bootedAt)).toMatchObject({ state: 'waiting', nextSlot: due, wakeAt: due })
    expect(fixture.registry.maintenance.read()).toMatchObject({
      nextSlot: due,
      running: null,
      last: null
    })
    const saved = fixture.registry.maintenance.read()
    expect(
      await runKnowledgeMaintenance(fixture.registry, { ...input, cron: 'not cron' }, () => {})
    ).toMatchObject({ state: 'invalid', nextSlot: null })
    expect(
      await runKnowledgeMaintenance(
        fixture.registry,
        { ...input, timezone: 'Mars/Olympus' },
        () => {}
      )
    ).toMatchObject({ state: 'invalid', nextSlot: null })
    expect(fixture.registry.maintenance.read()).toEqual(saved)
    let response = await tick(due)
    let steps = 1
    while (response.state === 'running' && steps < 10) {
      response = await tick(due)
      steps++
    }
    expect(response.state).toBe('completed')
    expect(steps).toBe(3)
    const last = fixture.registry.maintenance.read()!
    expect(last).toMatchObject({
      nextSlot: Date.parse('2026-12-08T11:30:00.000Z'),
      running: null,
      last: { slot: due, startedAt: due, recovered: false, targets: [] }
    })
    expect(last.last!.results.filter((result) => result.state === 'failed')).toHaveLength(1)
    expect(last.last!.results.filter((result) => result.state === 'completed')).toHaveLength(3)
    expect(last.last!.results.reduce((sum, result) => sum + result.linked, 0)).toBe(3)
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === privateClaim.items![0]!.id
      )!.metadata.revision
    ).toBe(2)
    expect(
      (await fixture.store.read(conversation)).current.find(
        (record) => record.metadata.id === conversationClaim.items![0]!.id
      )!.metadata.revision
    ).toBe(2)
    const secondary = await openKnowledgeMaintenanceStore(
      fixture.registry,
      fixture.registry.binding('z-ready')!
    )
    try {
      expect(
        (await secondary.store.read(fixture.access)).current.find(
          (record) => record.metadata.id === ready.claimId
        )!.metadata.revision
      ).toBe(2)
    } finally {
      secondary.store.close()
    }
    const protectedStore = await openKnowledgeMaintenanceStore(
      fixture.registry,
      fixture.registry.binding('readonly')!
    )
    try {
      expect(
        (await protectedStore.store.read(fixture.access)).current.find(
          (record) => record.metadata.id === readonly.claimId
        )!.metadata.revision
      ).toBe(1)
    } finally {
      protectedStore.store.close()
    }
    const restarted = await KnowledgeRegistry.open(fixture.registry.directory)
    try {
      expect(restarted!.maintenance.read()).toEqual(last)
    } finally {
      restarted?.close()
    }
    const restartAt = Date.parse('2026-12-08T12:00:00.000Z')
    const manifest = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    expect(await tick(restartAt, restartAt)).toMatchObject({
      state: 'waiting',
      wakeAt: restartAt + 60_000
    })
    expect(await tick(restartAt + 59_999, restartAt)).toMatchObject({
      state: 'waiting',
      wakeAt: restartAt + 60_000
    })
    response = await tick(restartAt + 60_000, restartAt)
    for (let count = 0; response.state === 'running' && count < 10; count++) {
      response = await tick(restartAt + 60_000, restartAt)
    }
    expect(response.state).toBe('completed')
    expect(fixture.registry.maintenance.read()!.last!.slot).toBe(
      Date.parse('2026-12-08T11:30:00.000Z')
    )
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
  } finally {
    await fixture.close()
  }
})
