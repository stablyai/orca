import { describe, expect, it, vi } from 'vitest'
import { assessWslMoveScopeTerminals, WSL_MOVE_TERMINAL_CENSUS_ID } from './wsl-move-scope-gate'
import type { WslMoveGateInputs } from './wsl-move-terminal-gate'

const scope = {
  workspaceIds: ['wt-moving'],
  workspaceKeys: new Set(['wt-moving'])
}
const quiet: WslMoveGateInputs = {
  panes: [],
  chats: [],
  runningAutomationRunIds: [],
  activeDispatchIds: []
}
const restoredBusy: WslMoveGateInputs = {
  ...quiet,
  panes: [
    {
      paneKey: 'tab-1:leaf-1',
      foreground: 'process-running',
      scrollbackBytes: 10
    }
  ]
}

/** Main records a restored pane's daemon session only once the census has run. */
function relaunched(census: () => Promise<boolean>) {
  let recorded = false
  return {
    refreshTerminals: vi.fn(async () => {
      const answered = await census()
      recorded = answered
      return answered
    }),
    gateInputs: vi.fn(async () => (recorded ? restoredBusy : quiet))
  }
}

describe("a planned move's terminal gate", () => {
  it.each([
    ['answers late', async () => false],
    [
      'throws',
      async (): Promise<boolean> => {
        throw new Error('daemon gone')
      }
    ]
  ])('defers this attempt, never holding a pane, when the census %s', async (_label, census) => {
    const verdict = await assessWslMoveScopeTerminals(relaunched(census), scope, {
      inFlightAutomationRunIds: []
    })
    expect(verdict).toEqual({
      verdict: 'blocked',
      blockers: [
        {
          kind: 'unverifiable',
          ids: [WSL_MOVE_TERMINAL_CENSUS_ID],
          actions: ['wait', 'skip-project'],
          causes: { [WSL_MOVE_TERMINAL_CENSUS_ID]: 'list_silent' }
        }
      ]
    })
  })

  it('defers, never passing, when the census port is missing', async () => {
    const deps = relaunched(async () => true)
    const verdict = await assessWslMoveScopeTerminals(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a wiring that dropped the port.
      { gateInputs: deps.gateInputs } as unknown as Parameters<
        typeof assessWslMoveScopeTerminals
      >[0],
      scope,
      { inFlightAutomationRunIds: [] }
    )
    expect(verdict).toMatchObject({
      verdict: 'blocked',
      blockers: [{ kind: 'unverifiable', ids: [WSL_MOVE_TERMINAL_CENSUS_ID] }]
    })
  })
})
