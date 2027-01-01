import { describe, expect, it } from 'vitest'
import {
  archiveEndedWaitsAcrossHosts,
  groupEndedWaitsByHost,
  type EndedWaitHostTarget
} from './bot-wait-bulk-archive'

describe('bot wait bulk archive across hosts', () => {
  it('groups ended waits by owning host and deduplicates repeated ids', () => {
    const targets: EndedWaitHostTarget[] = [
      { hostId: 'local', botId: 'bot-a', automationId: 'w-1' },
      { hostId: 'local', botId: 'bot-a', automationId: 'w-1' },
      { hostId: 'local', botId: 'bot-b', automationId: 'w-2' },
      { hostId: 'runtime:env-1', botId: 'bot-c', automationId: 'w-3' },
      { hostId: 'runtime:env-2', botId: 'bot-d', automationId: 'w-4' }
    ]

    const grouped = groupEndedWaitsByHost(targets)
    expect(grouped).toEqual([
      { hostId: 'local', automationIds: ['w-1', 'w-2'] },
      { hostId: 'runtime:env-1', automationIds: ['w-3'] },
      { hostId: 'runtime:env-2', automationIds: ['w-4'] }
    ])
  })

  it('archives capable hosts while reporting legacy paired hosts without aborting local cleanup', async () => {
    const calls: { hostId: string; automationIds: string[] }[] = []
    const targets: EndedWaitHostTarget[] = [
      { hostId: 'local', botId: 'bot-local', automationId: 'local-1' },
      { hostId: 'local', botId: 'bot-local', automationId: 'local-2' },
      { hostId: 'runtime:env-new', botId: 'bot-new', automationId: 'remote-1' },
      { hostId: 'runtime:env-old', botId: 'bot-old', automationId: 'legacy-1' }
    ]

    const summary = await archiveEndedWaitsAcrossHosts({
      targets,
      supportsArchive: (hostId) => hostId !== 'runtime:env-old',
      callArchive: async (hostId, params) => {
        calls.push({ hostId, automationIds: [...(params.automationIds ?? [])] })
        return {
          archivedIds: [...(params.automationIds ?? [])],
          archivedCount: params.automationIds?.length ?? 0,
          preservedCount: 1
        }
      }
    })

    expect(calls).toEqual([
      { hostId: 'local', automationIds: ['local-1', 'local-2'] },
      { hostId: 'runtime:env-new', automationIds: ['remote-1'] }
    ])
    expect(summary).toEqual({
      archivedCount: 3,
      preservedCount: 2,
      failedCount: 0,
      archivedIdsByHost: {
        local: ['local-1', 'local-2'],
        'runtime:env-new': ['remote-1']
      },
      failedIdsByHost: {},
      unsupportedHostIds: ['runtime:env-old'],
      failedHosts: []
    })
  })

  it('isolates per-host RPC failures so healthy hosts still archive and handles empty input cleanly', async () => {
    const empty = await archiveEndedWaitsAcrossHosts({
      targets: [],
      supportsArchive: () => true,
      callArchive: async () => ({ archivedIds: [], archivedCount: 0, preservedCount: 0 })
    })
    expect(empty).toEqual({
      archivedCount: 0,
      preservedCount: 0,
      failedCount: 0,
      archivedIdsByHost: {},
      failedIdsByHost: {},
      unsupportedHostIds: [],
      failedHosts: []
    })

    const partial = await archiveEndedWaitsAcrossHosts({
      targets: [
        { hostId: 'local', botId: 'b1', automationId: 'w-local' },
        { hostId: 'runtime:env-down', botId: 'b2', automationId: 'w-remote' }
      ],
      supportsArchive: () => true,
      callArchive: async (hostId) => {
        if (hostId === 'runtime:env-down') {
          throw new Error('host unreachable')
        }
        return { archivedIds: ['w-local'], archivedCount: 1, preservedCount: 0 }
      }
    })
    expect(partial.archivedCount).toBe(1)
    expect(partial.archivedIdsByHost).toEqual({ local: ['w-local'] })
    expect(partial.failedHosts).toEqual([{ hostId: 'runtime:env-down', error: 'host unreachable' }])
    expect(partial.failedCount).toBe(1)
    expect(partial.failedIdsByHost).toEqual({ 'runtime:env-down': ['w-remote'] })
  })

  it('chunks host requests at 1,000 IDs and preserves earlier chunk successes if a later chunk fails or has rejected entries', async () => {
    const targets: EndedWaitHostTarget[] = Array.from({ length: 2_050 }, (_, index) => ({
      hostId: 'local',
      botId: 'bot-1',
      automationId: `w-${index}`
    }))

    const chunkLengths: number[] = []
    const full = await archiveEndedWaitsAcrossHosts({
      targets,
      supportsArchive: () => true,
      callArchive: async (_hostId, params) => {
        const ids = params.automationIds ?? []
        chunkLengths.push(ids.length)
        return {
          archivedIds: [...ids],
          archivedCount: ids.length,
          preservedCount: 0,
          failedIds: [],
          failedCount: 0
        }
      }
    })
    expect(chunkLengths).toEqual([1_000, 1_000, 50])
    expect(full.archivedCount).toBe(2_050)
    expect(full.archivedIdsByHost.local).toHaveLength(2_050)
    expect(full.failedHosts).toEqual([])
    expect(full.failedCount).toBe(0)

    let callIndex = 0
    const partialChunkThrow = await archiveEndedWaitsAcrossHosts({
      targets: targets.slice(0, 1_001),
      supportsArchive: () => true,
      callArchive: async (_hostId, params) => {
        callIndex += 1
        const ids = params.automationIds ?? []
        if (callIndex === 2) {
          throw new Error('second chunk timed out')
        }
        return {
          archivedIds: [...ids],
          archivedCount: ids.length,
          preservedCount: 0,
          failedIds: [],
          failedCount: 0
        }
      }
    })
    expect(partialChunkThrow.archivedCount).toBe(1_000)
    expect(partialChunkThrow.archivedIdsByHost.local).toHaveLength(1_000)
    expect(partialChunkThrow.failedCount).toBe(1)
    expect(partialChunkThrow.failedIdsByHost.local).toEqual(['w-1000'])
    expect(partialChunkThrow.failedHosts).toEqual([
      { hostId: 'local', error: 'second chunk timed out' }
    ])

    const partialEntryFailures = await archiveEndedWaitsAcrossHosts({
      targets: [
        { hostId: 'local', botId: 'bot-1', automationId: 'w-ok' },
        { hostId: 'local', botId: 'bot-1', automationId: 'w-fenced' }
      ],
      supportsArchive: () => true,
      callArchive: async () => ({
        archivedIds: ['w-ok'],
        archivedCount: 1,
        preservedCount: 0,
        failedIds: ['w-fenced'],
        failedCount: 1,
        error: 'Automation is fenced to remote host.'
      })
    })
    expect(partialEntryFailures.archivedCount).toBe(1)
    expect(partialEntryFailures.archivedIdsByHost).toEqual({ local: ['w-ok'] })
    expect(partialEntryFailures.failedCount).toBe(1)
    expect(partialEntryFailures.failedIdsByHost).toEqual({ local: ['w-fenced'] })
    expect(partialEntryFailures.failedHosts).toEqual([
      { hostId: 'local', error: 'Automation is fenced to remote host.' }
    ])
  })
})
