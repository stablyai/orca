import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState, getDefaultSettings } from '#shared/orca-profiles/constants'
import { SettingsUpdate } from '#shared/rpc-contract/client-ui/client-settings-params'
import { buildRuntimeClientSettingsPatch } from '../../runtime/client/settings/runtime-client-settings-shape'
import { updateSettings } from '../../persistence/applying-settings/settings-update'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'

function createState(overrides: Partial<PersistedState['settings']> = {}): {
  state: PersistedState
  operations: Parameters<typeof updateSettings>[0]
} {
  const baseState = getDefaultPersistedState('/tmp/orca-test')
  const state: PersistedState = {
    ...baseState,
    settings: {
      ...baseState.settings,
      ...overrides
    }
  }
  const operations: Parameters<typeof updateSettings>[0] = {
    state,
    bumpLocalWorktreeScanGeneration: vi.fn(),
    removeRetainedBlob: vi.fn(),
    scheduleSave: vi.fn(),
    notifySettingsChanged: vi.fn()
  }
  return { state, operations }
}

describe('githubProjects.viewOrderByProject persistence updates', () => {
  const projectA = 'organization:github:4247'
  const projectB = 'user:octocat:3'

  it('defaults viewOrderByProject cleanly and preserves sibling projects on update and reset', () => {
    const defaults = getDefaultSettings('/tmp/orca-test')
    expect(defaults.githubProjects?.viewOrderByProject).toEqual({})

    const { operations } = createState()
    const first = SettingsUpdate.parse({
      githubProjects: {
        pinned: [],
        recent: [],
        lastViewByProject: { [projectA]: { viewId: 'PVTV_1' } },
        viewOrderByProject: {
          [projectA]: ['PVTV_1', 'PVTV_3', 'PVTV_12', 'PVTV_5', 'PVTV_21'],
          [projectB]: ['PVTV_b2', 'PVTV_b1']
        },
        activeProject: null
      }
    })
    const saved = updateSettings(
      operations,
      buildRuntimeClientSettingsPatch(operations.state.settings, first, process.platform)
    )
    expect(saved.githubProjects?.viewOrderByProject).toEqual({
      [projectA]: ['PVTV_1', 'PVTV_3', 'PVTV_12', 'PVTV_5', 'PVTV_21'],
      [projectB]: ['PVTV_b2', 'PVTV_b1']
    })

    // A legacy or mobile write omitting viewOrderByProject must not wipe desktop custom tab orders.
    const mobileOrLegacyWrite = SettingsUpdate.parse({
      githubProjects: {
        pinned: [{ owner: 'github', ownerType: 'organization', number: 4247 }],
        recent: [],
        lastViewByProject: { [projectA]: { viewId: 'PVTV_12' } },
        activeProject: null
      }
    })
    const afterOmittedOrderWrite = updateSettings(
      operations,
      buildRuntimeClientSettingsPatch(
        operations.state.settings,
        mobileOrLegacyWrite,
        process.platform
      )
    )
    expect(afterOmittedOrderWrite.githubProjects?.lastViewByProject).toEqual({
      [projectA]: { viewId: 'PVTV_12' }
    })
    expect(afterOmittedOrderWrite.githubProjects?.pinned).toEqual([
      { owner: 'github', ownerType: 'organization', number: 4247 }
    ])
    expect(afterOmittedOrderWrite.githubProjects?.viewOrderByProject).toEqual({
      [projectA]: ['PVTV_1', 'PVTV_3', 'PVTV_12', 'PVTV_5', 'PVTV_21'],
      [projectB]: ['PVTV_b2', 'PVTV_b1']
    })

    // Clearing projectA leaves projectB intact.
    const clearedA = SettingsUpdate.parse({
      githubProjects: {
        pinned: [],
        recent: [],
        lastViewByProject: { [projectA]: { viewId: 'PVTV_12' } },
        viewOrderByProject: {
          [projectB]: ['PVTV_b2', 'PVTV_b1']
        },
        activeProject: null
      }
    })
    const afterClearA = updateSettings(
      operations,
      buildRuntimeClientSettingsPatch(operations.state.settings, clearedA, process.platform)
    )
    expect(afterClearA.githubProjects?.viewOrderByProject).toEqual({
      [projectB]: ['PVTV_b2', 'PVTV_b1']
    })
  })
})
