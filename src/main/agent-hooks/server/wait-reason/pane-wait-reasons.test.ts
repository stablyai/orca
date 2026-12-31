import { describe, expect, it, vi } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import { PaneWaitReasons } from './pane-wait-reasons'

function makeRow(
  paneKey: string,
  overrides: Partial<EnrichedAgentHookEventPayload> = {}
): EnrichedAgentHookEventPayload {
  return {
    paneKey,
    tabId: paneKey.split(':')[0],
    worktreeId: 'wt-shared',
    connectionId: null,
    receivedAt: 10_000,
    stateStartedAt: 9_000,
    turnStartedAt: 9_000,
    personSentAt: 9_000,
    payload: {
      state: 'working',
      prompt: 'Watch PR checks',
      agentType: 'claude',
      toolName: 'Bash',
      toolInput: 'orca agent wait-reason "Waiting on CI"'
    },
    toolUseId: 'tool-1',
    ...overrides
  }
}

describe('PaneWaitReasons', () => {
  it('stores independent wait reasons per session/pane even in the same workspace', () => {
    const republished: string[] = []
    const rows = new Map<string, EnrichedAgentHookEventPayload>([
      ['tab-1:leaf-a', makeRow('tab-1:leaf-a')],
      ['tab-1:leaf-b', makeRow('tab-1:leaf-b')]
    ])
    const store = new PaneWaitReasons(
      { resolve: (key) => key },
      { get: (key) => rows.get(key) },
      (key) => republished.push(key)
    )

    expect(store.set('tab-1:leaf-a', 'Waiting on CI')).toEqual({
      changed: true,
      waitReason: 'Waiting on CI'
    })
    expect(store.set('tab-1:leaf-b', 'Waiting on review')).toEqual({
      changed: true,
      waitReason: 'Waiting on review'
    })

    expect(store.get('tab-1:leaf-a')).toBe('Waiting on CI')
    expect(store.get('tab-1:leaf-b')).toBe('Waiting on review')
    expect(store.stitch(rows.get('tab-1:leaf-a')!).waitReason).toBe('Waiting on CI')
    expect(store.stitch(rows.get('tab-1:leaf-b')!).waitReason).toBe('Waiting on review')

    // Clearing one leaves the sibling intact
    expect(store.set('tab-1:leaf-a', null)).toEqual({ changed: true, waitReason: null })
    expect(store.get('tab-1:leaf-a')).toBeUndefined()
    expect(store.get('tab-1:leaf-b')).toBe('Waiting on review')
    expect(republished).toEqual(['tab-1:leaf-a', 'tab-1:leaf-b', 'tab-1:leaf-a'])
  })

  it('survives origin CLI PostToolUse and routine polls, then auto-clears on resume, edit, finish, or exit', () => {
    const republish = vi.fn()
    const rowA = makeRow('tab-1:leaf-a')
    const rows = new Map<string, EnrichedAgentHookEventPayload>([['tab-1:leaf-a', rowA]])
    const store = new PaneWaitReasons(
      { resolve: (key) => key },
      { get: (key) => rows.get(key) },
      republish
    )

    store.set('tab-1:leaf-a', 'Waiting on CI')

    // 1. Origin tool finishes (PostToolUse clears toolName) -> preserved
    const afterCli = makeRow('tab-1:leaf-a', {
      receivedAt: 10_500,
      payload: { state: 'working', prompt: 'Watch PR checks', agentType: 'claude' },
      toolUseId: 'tool-1'
    })
    expect(store.onRowTransition('tab-1:leaf-a', rowA, afterCli, {})).toBe(false)
    expect(store.get('tab-1:leaf-a')).toBe('Waiting on CI')

    // 2. Routine poll command -> preserved
    const pollCheck = makeRow('tab-1:leaf-a', {
      receivedAt: 11_000,
      payload: {
        state: 'working',
        prompt: 'Watch PR checks',
        agentType: 'claude',
        toolName: 'Bash',
        toolInput: 'gh pr checks'
      },
      toolUseId: 'tool-2'
    })
    expect(store.onRowTransition('tab-1:leaf-a', afterCli, pollCheck, {})).toBe(false)
    expect(store.get('tab-1:leaf-a')).toBe('Waiting on CI')

    // 3. Substantive file edit begins -> auto-cleared
    const editTool = makeRow('tab-1:leaf-a', {
      receivedAt: 12_000,
      payload: {
        state: 'working',
        prompt: 'Watch PR checks',
        agentType: 'claude',
        toolName: 'Edit',
        toolInput: 'src/index.ts'
      },
      toolUseId: 'tool-3'
    })
    expect(store.onRowTransition('tab-1:leaf-a', pollCheck, editTool, {})).toBe(true)
    expect(store.get('tab-1:leaf-a')).toBeUndefined()

    // 4. Set again, then finish turn (working -> done) -> auto-cleared
    store.set('tab-1:leaf-a', 'Waiting on CI')
    const finished = makeRow('tab-1:leaf-a', {
      receivedAt: 13_000,
      turnEndedAt: 13_000,
      payload: { state: 'done', prompt: 'Watch PR checks', agentType: 'claude' }
    })
    expect(store.onRowTransition('tab-1:leaf-a', editTool, finished, {})).toBe(true)
    expect(store.get('tab-1:leaf-a')).toBeUndefined()

    // 5. Set again, then forget on exit/close/dispose -> cleared
    store.set('tab-1:leaf-a', 'Waiting on review')
    expect(store.forget('tab-1:leaf-a')).toBe(true)
    expect(store.get('tab-1:leaf-a')).toBeUndefined()
  })

  it('follows moved panes and clears cleanly on new prompt or clearAll', () => {
    const row = makeRow('tab-1:leaf-a')
    const store = new PaneWaitReasons(
      { resolve: (key) => key },
      { get: (key) => (key === 'tab-1:leaf-a' ? row : undefined) },
      () => {}
    )
    store.set('tab-1:leaf-a', 'Waiting on CI')
    store.move('tab-1:leaf-a', 'tab-2:leaf-b')
    expect(store.get('tab-1:leaf-a')).toBeUndefined()
    expect(store.get('tab-2:leaf-b')).toBe('Waiting on CI')

    const newPrompt = makeRow('tab-2:leaf-b', {
      receivedAt: 14_000,
      turnStartedAt: 14_000,
      personSentAt: 14_000,
      hookEventName: 'UserPromptSubmit'
    })
    expect(
      store.onRowTransition('tab-2:leaf-b', row, newPrompt, { hookEventName: 'UserPromptSubmit' })
    ).toBe(true)
    expect(store.get('tab-2:leaf-b')).toBeUndefined()

    store.set('tab-2:leaf-b', 'Waiting on deploy')
    store.clear()
    expect(store.get('tab-2:leaf-b')).toBeUndefined()
  })
})
