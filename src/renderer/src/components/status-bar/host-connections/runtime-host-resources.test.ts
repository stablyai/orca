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
