import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseChatSplitState, type ChatSplitReference } from './chat-split-reference'
import { useChatSplitStore } from './chat-split-state'
import { chatSplitGrid } from './chat-split-layout'

it('discards a ratio gesture after its split is replaced but accepts a gesture across focus changes', () => {
  const initial = parseChatSplitState(
    JSON.stringify({
      version: 2,
      enabled: true,
      focusedPane: 'a',
      panes: ['a', 'b', 'c'].map((id) => ({ id, reference: null })),
      layout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'a' },
        second: {
          type: 'split',
          direction: 'vertical',
          ratio: 0.4,
          first: { type: 'leaf', groupId: 'b' },
          second: { type: 'leaf', groupId: 'c' }
        }
      }
    })
  )!
  useChatSplitStore.setState({ snapshot: initial })
  vi.stubGlobal('localStorage', { setItem: () => {} })
  try {
    useChatSplitStore.getState().removePane('a')
    const promoted = useChatSplitStore.getState().snapshot.layout
    useChatSplitStore.getState().setRatio([], 0.8, initial.layout)
    expect(useChatSplitStore.getState().snapshot.layout).toBe(promoted)
    expect(promoted).toMatchObject({ ratio: 0.4 })
    useChatSplitStore.getState().update({ focusedPane: 'c' })
    useChatSplitStore.getState().setRatio([], 0.63, promoted)
    expect(useChatSplitStore.getState().snapshot.layout).toMatchObject({ ratio: 0.63 })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps pane references and focus attached to stable IDs when a sibling is added then removed', () => {
  const panes = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    reference: {
      worktreeId: `project-${id}`,
      tabId: `tab-${id}`,
      sessionId: `chat-${id}`,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    } satisfies ChatSplitReference
  }))
  const initial = parseChatSplitState(
    JSON.stringify({
      version: 1,
      enabled: true,
      direction: 'horizontal',
      ratio: 0.4,
      focusedPane: 0,
      panes: panes.slice(0, 2).map((pane) => pane.reference)
    })
  )!
  useChatSplitStore.setState({ snapshot: initial })
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => saved.set(key, value) })
  const third = useChatSplitStore.getState().addPane('pane-0', 'down', panes[2]!.reference)
  expect(third).toBeTypeOf('string')
  const fourth = useChatSplitStore.getState().addPane('pane-1', 'up', panes[3]!.reference)
  expect(fourth).toBeTypeOf('string')
  const before = useChatSplitStore.getState().snapshot
  expect(before.panes).toHaveLength(4)
  expect(useChatSplitStore.getState().addPane('pane-1', 'right', panes[0]!.reference)).toBeNull()
  useChatSplitStore.getState().update({ focusedPane: third! })
  useChatSplitStore.getState().removePane('pane-0')
  const after = useChatSplitStore.getState().snapshot
  expect(after.panes.find((pane) => pane.id === third)?.reference).toEqual(panes[2]!.reference)
  expect(after.focusedPane).toBe(third)
  expect(after.layout.type === 'split' && after.layout.second).toEqual(
    before.layout.type === 'split' && before.layout.second
  )
  useChatSplitStore.getState().removePane(third!)
  const final = useChatSplitStore.getState().snapshot
  expect(final.panes).toHaveLength(2)
  expect(final.panes.some((pane) => pane.id === final.focusedPane)).toBe(true)
  expect(parseChatSplitState(JSON.stringify(final))).toEqual(final)
  useChatSplitStore.getState().setPane('pane-1', panes[3]!.reference)
  expect(useChatSplitStore.getState().snapshot).toBe(final)
  expect(parseChatSplitState(saved.get('orca.cross-project-chat-split.v2')!)).toEqual(final)
  vi.unstubAllGlobals()
})

it('retains the exact layout while maximizing and clears a removed maximized pane before saving', () => {
  const initial = parseChatSplitState(
    JSON.stringify({
      version: 1,
      enabled: true,
      direction: 'horizontal',
      ratio: 0.37,
      focusedPane: 0,
      panes: [null, null]
    })
  )!
  useChatSplitStore.setState({ snapshot: initial })
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => saved.set(key, value) })
  try {
    const third = useChatSplitStore.getState().addPane('pane-1', 'down', null)!
    const layout = useChatSplitStore.getState().snapshot.layout
    useChatSplitStore.getState().toggleMaximize(third)
    expect(useChatSplitStore.getState().snapshot.maximizedPane).toBe(third)
    expect(useChatSplitStore.getState().snapshot.layout).toBe(layout)
    expect(parseChatSplitState(saved.get('orca.cross-project-chat-split.v2')!)).toEqual(
      useChatSplitStore.getState().snapshot
    )
    useChatSplitStore.getState().toggleMaximize(third)
    expect(useChatSplitStore.getState().snapshot.maximizedPane).toBeNull()
    expect(useChatSplitStore.getState().snapshot.layout).toBe(layout)
    useChatSplitStore.getState().toggleMaximize(third)
    useChatSplitStore.getState().update({ focusedPane: 'pane-0' })
    expect(useChatSplitStore.getState().snapshot.maximizedPane).toBeNull()
    expect(useChatSplitStore.getState().snapshot.layout).toBe(layout)
    useChatSplitStore.getState().toggleMaximize(third)
    useChatSplitStore.getState().removePane(third)
    expect(useChatSplitStore.getState().snapshot.maximizedPane).toBeNull()
    expect(useChatSplitStore.getState().snapshot.panes).toHaveLength(2)
    expect(parseChatSplitState(saved.get('orca.cross-project-chat-split.v2')!)).toEqual(
      useChatSplitStore.getState().snapshot
    )
    useChatSplitStore.getState().toggleMaximize('pane-0')
    useChatSplitStore.getState().setPane('pane-0', null)
    expect(useChatSplitStore.getState().snapshot.maximizedPane).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('grows beyond six while preserving every exact session through arrange, presets and restore', () => {
  useChatSplitStore.setState({
    snapshot: parseChatSplitState(
      JSON.stringify({
        version: 1,
        enabled: false,
        direction: 'horizontal',
        ratio: 0.5,
        focusedPane: 0,
        panes: [null, null]
      })
    )!
  })
  vi.stubGlobal('localStorage', { setItem: () => {} })
  const references: ChatSplitReference[] = Array.from({ length: 12 }, (_, index) =>
    String(index)
  ).map((id) => ({
    worktreeId: 'same-project',
    tabId: `tab-${id}`,
    sessionId: `chat-${id}`,
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }))
  try {
    for (const reference of references) {
      expect(useChatSplitStore.getState().placeChat(reference)).toBeTypeOf('string')
    }
    const full = useChatSplitStore.getState().snapshot
    expect(full.panes.map((pane) => pane.reference)).toEqual(references)
    useChatSplitStore
      .getState()
      .update({ layout: chatSplitGrid(full.panes.map((pane) => pane.id)) })
    expect(
      parseChatSplitState(JSON.stringify(useChatSplitStore.getState().snapshot))?.panes
    ).toEqual(full.panes)
    useChatSplitStore.getState().setPaneCount(2)
    expect(useChatSplitStore.getState().snapshot.panes.map((pane) => pane.reference)).toEqual(
      references
    )
    const replacement = {
      ...references[1]!,
      tabId: 'replacement-tab',
      sessionId: 'replacement-session'
    }
    expect(useChatSplitStore.getState().placeChat(replacement, full.panes[1]!.id)).toBe(
      full.panes[1]!.id
    )
    expect(useChatSplitStore.getState().snapshot.panes[1]!.reference).toEqual(replacement)
    expect(useChatSplitStore.getState().snapshot.panes[0]!.reference).toEqual(references[0])
    const beforeDuplicate = useChatSplitStore.getState().snapshot
    expect(useChatSplitStore.getState().placeChat(references[0]!, full.panes[2]!.id)).toBeNull()
    expect(useChatSplitStore.getState().snapshot).toBe(beforeDuplicate)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('persists distinct conversations from one project without replacing an occupied pane', () => {
  useChatSplitStore.setState({
    snapshot: parseChatSplitState(
      JSON.stringify({
        version: 1,
        enabled: true,
        direction: 'horizontal',
        ratio: 0.4,
        focusedPane: 0,
        panes: [null, null]
      })
    )!
  })
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => saved.set(key, value) })
  const first: ChatSplitReference = {
    worktreeId: 'same-project',
    tabId: 'first-tab',
    sessionId: 'first-session',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const second = { ...first, tabId: 'second-tab', sessionId: 'second-session' }
  try {
    expect(useChatSplitStore.getState().placeChat(first)).toBe('pane-0')
    expect(useChatSplitStore.getState().placeChat(second)).toBe('pane-1')
    const split = useChatSplitStore.getState().snapshot
    expect(split.panes.map((pane) => pane.reference?.sessionId)).toEqual([
      'first-session',
      'second-session'
    ])
    expect(parseChatSplitState(saved.get('orca.cross-project-chat-split.v2')!)).toEqual(split)
    expect(useChatSplitStore.getState().placeChat({ ...first })).toBe('pane-0')
    expect(useChatSplitStore.getState().placeChat(first, 'pane-1')).toBeNull()
    useChatSplitStore.getState().removePane('pane-0')
    expect(useChatSplitStore.getState().snapshot.panes).toEqual([
      { id: 'pane-1', reference: second }
    ])
    expect(parseChatSplitState(saved.get('orca.cross-project-chat-split.v2')!)).toEqual(
      useChatSplitStore.getState().snapshot
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
