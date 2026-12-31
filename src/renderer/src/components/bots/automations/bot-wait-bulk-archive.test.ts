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
      archivedIdsByHost: {
        local: ['local-1', 'local-2'],
        'runtime:env-new': ['remote-1']
      },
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
      archivedIdsByHost: {},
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
  })
})
