import { describe, expect, it } from 'vitest'
import type { AgentCatalogRowProps } from './AgentCatalogRow'
import { agentCatalogRowInitiallyExpanded } from './agent-catalog-row-expansion'

function makeRow(overrides: Partial<AgentCatalogRowProps> = {}): AgentCatalogRowProps {
  return {
    agentId: 'dsh',
    cmdOverride: '',
    defaultArgs: '',
    argsOverride: '',
    defaultEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
    envOverride: {},
    environmentNames: [],
    ...overrides
  } as AgentCatalogRowProps
}

describe('agentCatalogRowInitiallyExpanded', () => {
  it('stays collapsed for dsh when no custom env names are saved', () => {
    expect(agentCatalogRowInitiallyExpanded(makeRow())).toBe(false)
  })

  it('expands when custom environment names are saved', () => {
    expect(agentCatalogRowInitiallyExpanded(makeRow({ environmentNames: ['FOO'] }))).toBe(true)
  })

  it('expands when cmdOverride is set', () => {
    expect(agentCatalogRowInitiallyExpanded(makeRow({ cmdOverride: '/usr/local/bin/dsh' }))).toBe(
      true
    )
  })

  it('falls back to comparing envOverride against defaultEnv when environmentNames is undefined', () => {
    expect(
      agentCatalogRowInitiallyExpanded(
        makeRow({
          environmentNames: undefined,
          defaultEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
          envOverride: { DSH_PERMISSION_MODE: 'danger-full-access' }
        })
      )
    ).toBe(false)

    expect(
      agentCatalogRowInitiallyExpanded(
        makeRow({
          environmentNames: undefined,
          defaultEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
          envOverride: { FOO: 'bar' }
        })
      )
    ).toBe(true)
  })
})
