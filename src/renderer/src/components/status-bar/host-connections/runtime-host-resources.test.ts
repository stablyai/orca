import { describe, expect, it } from 'vitest'
import {
  readRuntimeHostResources,
  toRuntimeHostResourceSamples,
  type RuntimeHostResourceResult
} from './runtime-host-resources'

describe('runtime-host-resources unattributedTerminalCount', () => {
  it('preserves positive unattributedTerminalCount and treats missing or 0 as absent', async () => {
    const withUnmeasured = await readRuntimeHostResources('env-a', async () => ({
      worktrees: [],
      unattributedTerminalCount: 2
    }))
    expect(withUnmeasured).toEqual({
      status: 'sampled',
      worktrees: [],
      unattributedTerminalCount: 2
    })

    const legacyServer = await readRuntimeHostResources('env-legacy', async () => ({
      worktrees: []
    }))
    expect(legacyServer).toEqual({
      status: 'sampled',
      worktrees: []
    })

    const zeroServer = await readRuntimeHostResources('env-zero', async () => ({
      worktrees: [],
      unattributedTerminalCount: 0
    }))
    expect(zeroServer).toEqual({
      status: 'sampled',
      worktrees: []
    })
  })

  it('carries unattributedTerminalCount into RuntimeHostResourceSample', () => {
    const results: Record<string, RuntimeHostResourceResult> = {
      'env-a': { status: 'sampled', worktrees: [], unattributedTerminalCount: 3 },
      'env-b': { status: 'sampled', worktrees: [] },
      'env-c': { status: 'unreachable' }
    }
    const labels: Record<string, string> = {
      'env-a': 'build-box',
      'env-b': 'staging-vm',
      'env-c': 'offline-box'
    }
    const hostLabel = (id: string) => labels[id] ?? id

    expect(toRuntimeHostResourceSamples(results, hostLabel)).toEqual([
      {
        hostId: 'runtime:env-a',
        hostLabel: 'build-box',
        worktrees: [],
        unattributedTerminalCount: 3
      },
      {
        hostId: 'runtime:env-b',
        hostLabel: 'staging-vm',
        worktrees: []
      }
    ])
  })
})

describe('runtime-host-resources PTY health', () => {
  it('carries a well-formed host.pty into the sample', async () => {
    const result = await readRuntimeHostResources('env-a', async () => ({
      worktrees: [],
      host: { pty: { limit: 511, used: 500, orcaOwned: 20 } }
    }))
    expect(result).toEqual({
      status: 'sampled',
      worktrees: [],
      pty: { limit: 511, used: 500, orcaOwned: 20 }
    })
    const results: Record<string, RuntimeHostResourceResult> = {
      'env-a': { status: 'sampled', worktrees: [], pty: { limit: 511, used: 500, orcaOwned: 20 } }
    }
    expect(toRuntimeHostResourceSamples(results, () => 'box')).toEqual([
      {
        hostId: 'runtime:env-a',
        hostLabel: 'box',
        worktrees: [],
        pty: { limit: 511, used: 500, orcaOwned: 20 }
      }
    ])
  })

  it('keeps null sides unknown and omits pty when the server predates it', async () => {
    const windows = await readRuntimeHostResources('env-win', async () => ({
      worktrees: [],
      host: { pty: { limit: null, used: null, orcaOwned: 4 } }
    }))
    expect(windows).toEqual({
      status: 'sampled',
      worktrees: [],
      pty: { limit: null, used: null, orcaOwned: 4 }
    })

    const legacy = await readRuntimeHostResources('env-legacy', async () => ({
      worktrees: [],
      host: { totalMemory: 1024 }
    }))
    expect(legacy).toEqual({ status: 'sampled', worktrees: [] })
  })

  it('rejects malformed counters instead of reading them as measured slots', async () => {
    const badOwned = await readRuntimeHostResources('env-bad', async () => ({
      worktrees: [],
      host: { pty: { limit: 511, used: 20, orcaOwned: 'many' } }
    }))
    expect(badOwned).toEqual({ status: 'sampled', worktrees: [] })

    const badLimit = await readRuntimeHostResources('env-bad-limit', async () => ({
      worktrees: [],
      host: { pty: { limit: -5, used: '20', orcaOwned: 2 } }
    }))
    expect(badLimit).toEqual({
      status: 'sampled',
      worktrees: [],
      pty: { limit: null, used: null, orcaOwned: 2 }
    })
  })
})
