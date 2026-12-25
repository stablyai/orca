import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { allowsDirectSshRelay } from '../../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { windowViewPatchForMain } from '../../window-save-view'
import {
  isHiddenRetainedSourceSessionHostId,
  visibleSessionHostIds
} from './orcad-retained-source-session'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function sshTarget(id: string, extra: Partial<SshTarget> = {}): SshTarget {
  return {
    id,
    label: id,
    host: `${id}.example.invalid`,
    port: 22,
    username: 'user',
    ...extra
  }
}

describe('visibleSessionHostIds (#42761)', () => {
  it('hides frozen journal-less fenced ssh partitions while preserving unfenced, rolled-back, and provisioning targets', () => {
    const userData = mkdtempSync(join(tmpdir(), 'orca-retained-session-'))
    tempDirs.push(userData)
    const store = {
      getSshTargets: () => [
        sshTarget('manual'),
        sshTarget('legacy-fenced', { orcadFence: { environmentId: 'env-1' } }),
        sshTarget('rolled-back', {
          orcadFence: { environmentId: 'env-2', sourceChangedAt: '2026-12-01T00:00:00.000Z' }
        }),
        sshTarget('provisioning', {
          orcadFence: { environmentId: 'env-3' },
          orcadProvisioning: { requestId: 'env-3', name: 'prov' }
        })
      ]
    }

    expect(
      visibleSessionHostIds(
        store,
        ['ssh:manual', 'ssh:legacy-fenced', 'ssh:rolled-back', 'ssh:provisioning', 'runtime:env-1'],
        () => userData
      )
    ).toEqual(['ssh:manual', 'ssh:rolled-back', 'ssh:provisioning', 'runtime:env-1'])

    expect(isHiddenRetainedSourceSessionHostId(store, 'ssh:legacy-fenced', () => userData)).toBe(
      true
    )
    expect(isHiddenRetainedSourceSessionHostId(store, 'ssh:manual', () => userData)).toBe(false)
    expect(isHiddenRetainedSourceSessionHostId(store, 'ssh:rolled-back', () => userData)).toBe(
      false
    )
    expect(isHiddenRetainedSourceSessionHostId(store, 'ssh:provisioning', () => userData)).toBe(
      false
    )
    expect(isHiddenRetainedSourceSessionHostId(store, 'runtime:env-1', () => userData)).toBe(false)
    expect(isHiddenRetainedSourceSessionHostId(store, 'local', () => userData)).toBe(false)
    expect(
      allowsDirectSshRelay(
        sshTarget('empty-changed', { orcadFence: { environmentId: 'env-4', sourceChangedAt: '' } })
      )
    ).toBe(false)
  })

  it('clears stale activeConnectionIdsAtShutdown on incremental local and runtime patches when main filters out every target (#71865)', () => {
    const stored = {
      ...getDefaultWorkspaceSession(),
      activeConnectionIdsAtShutdown: ['migrated-fenced']
    }
    const emptyFacts = () => ({
      activeWorktreeIdsOnShutdown: [],
      remoteSessionIdsByTabId: undefined,
      activeConnectionIdsAtShutdown: undefined
    })

    const localPatch = windowViewPatchForMain(
      stored,
      { activeConnectionIdsAtShutdown: ['migrated-fenced'] },
      'local',
      undefined,
      emptyFacts
    ).patch
    expect(Object.hasOwn(localPatch, 'activeConnectionIdsAtShutdown')).toBe(true)
    expect({ ...stored, ...localPatch }.activeConnectionIdsAtShutdown).toBeUndefined()

    const runtimePatch = windowViewPatchForMain(
      stored,
      { activeConnectionIdsAtShutdown: ['migrated-fenced'] },
      'runtime:env-1',
      undefined,
      emptyFacts
    ).patch
    expect(Object.hasOwn(runtimePatch, 'activeConnectionIdsAtShutdown')).toBe(true)
    expect({ ...stored, ...runtimePatch }.activeConnectionIdsAtShutdown).toBeUndefined()
  })
})
