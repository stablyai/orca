// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatPaneLifetime,
  useNativeChatPaneLifetimeEffect,
  useNativeChatPaneMountedRef
} from '../ownership/native-chat-pane-lifetime'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs,
  useNativeChatViewMemory,
  useNativeChatViewState,
  writeNativeChatViewMemory
} from '../ownership/native-chat-view-memory'
import {
  useNativeChatComposerError,
  useNativeChatComposerNotice
} from '../../composer/controls/use-native-chat-composer-notice'
import {
  assignNativeChatSurfaceSlots,
  EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE,
  type ShownNativeChatSurfaceEntry,
  type StructuredAgentSessionTab
} from './native-chat-surface-slots'

function makeEntry(
  id: string,
  overrides: Partial<ShownNativeChatSurfaceEntry> & {
    sessionId?: string
    worktreeId?: string
  } = {}
): ShownNativeChatSurfaceEntry {
  const worktreeId = overrides.worktreeId ?? `wt-${id}`
  const tab: StructuredAgentSessionTab = {
    id: `tab-${id}`,
    worktreeId,
    groupId: overrides.groupId ?? `group-${id}`,
    contentType: 'agent-session',
    entityId: overrides.sessionId ?? `session-${id}`,
    agentSessionAgent: 'claude',
    label: `Chat ${id}`,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  return {
    worktreeId,
    tab,
    groupId: overrides.groupId ?? `group-${id}`,
    owner: overrides.owner ?? 'local',
    isActive: overrides.isActive ?? true,
    isFocusedGroup: overrides.isFocusedGroup ?? true,
    preparingHandoff: overrides.preparingHandoff ?? false,
    hasSplitGroups: overrides.hasSplitGroups ?? false,
    handoffId: overrides.handoffId ?? null
  }
}

afterEach(() => {
  cleanup()
})

describe('assignNativeChatSurfaceSlots', () => {
  it('never mounts more slots than visible chat panes and reuses slots across workspaces and bot switches', () => {
    let state = EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE
    const seenSlotIds = new Set<string>()
    for (let i = 0; i < 25; i += 1) {
      // Every iteration simulates a different workspace/group (e.g. bot-to-bot across Home workspaces).
      state = assignNativeChatSurfaceSlots(state, [makeEntry(`chat-${i}`)])
      expect(state.slots).toHaveLength(1)
      seenSlotIds.add(state.slots[0]!.slotId)
    }
    expect([...seenSlotIds]).toEqual(['primary'])

    // Hiding all chats releases all mounted slots.
    state = assignNativeChatSurfaceSlots(state, [])
    expect(state.slots).toHaveLength(0)
  })

  it('preserves split-pane slot affinity on switch and sibling close', () => {
    let state = EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE
    state = assignNativeChatSurfaceSlots(state, [
      makeEntry('a', { groupId: 'g1', hasSplitGroups: true }),
      makeEntry('b', { groupId: 'g2', hasSplitGroups: true, isFocusedGroup: false })
    ])
    expect(state.slots.map((s) => s.slotId)).toEqual(['primary', 'split-1'])

    // Switch chat in split-1: neither slot remounts.
    state = assignNativeChatSurfaceSlots(state, [
      makeEntry('a', { groupId: 'g1', hasSplitGroups: true }),
      makeEntry('c', { groupId: 'g2', hasSplitGroups: true, isFocusedGroup: false })
    ])
    expect(state.slots.map((s) => s.slotId)).toEqual(['primary', 'split-1'])

    // Close g1: g2 keeps its existing split-1 instance instead of flickering to primary.
    state = assignNativeChatSurfaceSlots(state, [
      makeEntry('c', { groupId: 'g2', hasSplitGroups: false })
    ])
    expect(state.slots.map((s) => s.slotId)).toEqual(['split-1'])

    // Switching to another workspace reuses the surviving slot.
    state = assignNativeChatSurfaceSlots(state, [makeEntry('d', { groupId: 'g9' })])
    expect(state.slots.map((s) => s.slotId)).toEqual(['split-1'])
  })

  it('keys a pending-creation handoff only until the slot leaves that tab, and remounts on same-tab host change', () => {
    let state = EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE
    state = assignNativeChatSurfaceSlots(state, [makeEntry('a', { groupId: 'g1' })])
    expect(state.slots.map((s) => s.slotId)).toEqual(['primary'])

    // Pending worktree creation prepares handoff alongside active chat.
    state = assignNativeChatSurfaceSlots(state, [
      makeEntry('a', { groupId: 'g1' }),
      makeEntry('b', {
        groupId: 'g2',
        isActive: false,
        isFocusedGroup: false,
        preparingHandoff: true,
        handoffId: 'create-1'
      })
    ])
    expect(state.slots.map((s) => s.slotId)).toEqual(['primary', 'handoff:create-1'])

    // Redirect completes to tab-b: keeps the handoff instance without remounting.
    state = assignNativeChatSurfaceSlots(state, [makeEntry('b', { groupId: 'g2' })])
    expect(state.slots.map((s) => s.slotId)).toEqual(['handoff:create-1'])

    // Leaving tab-b returns to the shared primary slot.
    state = assignNativeChatSurfaceSlots(state, [makeEntry('c', { groupId: 'g3' })])
    expect(state.slots.map((s) => s.slotId)).toEqual(['primary'])

    // Same tab changing host gets a fresh key; switching to a different tab on another host reuses the slot.
    const beforeHostChange = state.slots[0]!.slotId
    state = assignNativeChatSurfaceSlots(state, [
      makeEntry('c', { groupId: 'g3', owner: 'env:remote-1' })
    ])
    expect(state.slots[0]!.slotId).not.toBe(beforeHostChange)

    const afterHostChange = state.slots[0]!.slotId
    state = assignNativeChatSurfaceSlots(state, [makeEntry('d', { groupId: 'g4', owner: 'local' })])
    expect(state.slots[0]!.slotId).toBe(afterHostChange)
  })

  it('never gives two split chats of one handoff the same slot id', () => {
    const handoff = (id: string, handoffId: string | null = 'create-1') =>
      makeEntry(id, { groupId: `g-${id}`, worktreeId: 'wt-new', hasSplitGroups: true, handoffId })
    const slotIds = (state: ReturnType<typeof assignNativeChatSurfaceSlots>) =>
      state.slots.map((slot) => slot.slotId)

    let state = assignNativeChatSurfaceSlots(EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE, [handoff('a')])
    expect(slotIds(state)).toEqual(['handoff:create-1'])

    // A new split listed first must not take the id the first chat still holds.
    state = assignNativeChatSurfaceSlots(state, [handoff('b'), handoff('a')])
    expect(slotIds(state)).toEqual(['handoff:create-1:tab-b', 'handoff:create-1'])

    // Creation finishes: both keep their instances.
    state = assignNativeChatSurfaceSlots(state, [handoff('b', null), handoff('a', null)])
    expect(slotIds(state)).toEqual(['handoff:create-1:tab-b', 'handoff:create-1'])
  })
})

describe('surviving chat surface isolation across swaps', () => {
  it('keeps one mounted instance while isolating per-chat view memory, notices, and lifetime effects', async () => {
    const tabA = { tabId: 'tab-a', worktreeId: 'wt-a', conversation: 'local:session-a' }
    const tabB = { tabId: 'tab-b', worktreeId: 'wt-b', conversation: 'local:session-b' }
    useAppStore.setState({
      unifiedTabsByWorktree: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: memory checks read only tab ids.
        'wt-a': [{ id: 'tab-a' } as Tab],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: memory checks read only tab ids.
        'wt-b': [{ id: 'tab-b' } as Tab]
      }
    })
    writeNativeChatViewMemory(tabA, 'row-sizes:1', { width: 600, rows: ['a-1'] })
    writeNativeChatViewMemory(tabB, 'row-sizes:1', { width: 600, rows: ['b-1'] })

    let mounts = 0
    const acquired: string[] = []
    const disposed: string[] = []
    type ProbeState = {
      findQuery: string
      promptHold: string | null
      keptRows: unknown
      noticesCount: number
      errorText: string | null
      setFindQuery: (q: string) => void
      setPromptHold: (v: string | null) => void
      setNotice: (text: string | null) => void
      reportError: (text: string | null) => void
    }
    const stateRef: { current: ProbeState | null } = { current: null }

    function Probe({ sessionId }: { sessionId: string }) {
      const [mounted] = useState(() => {
        mounts += 1
        return mounts
      })
      const [findQuery, setFindQuery] = useNativeChatViewState('find-query', '')
      const [promptHold, setPromptHold] = useNativeChatViewState<string | null>(
        'prompt-response-hold',
        null
      )
      const keptRows = useNativeChatViewMemory('row-sizes:1')
      const { notices, setNotice } = useNativeChatComposerNotice(undefined, null, sessionId)
      const { composerError, reportComposerError } = useNativeChatComposerError(
        { working: false, prompt: false, background: false, sending: false, retry: false },
        sessionId
      )
      useNativeChatPaneLifetimeEffect(
        useCallback(() => {
          acquired.push(sessionId)
          return () => {
            disposed.push(sessionId)
          }
        }, [sessionId])
      )
      useEffect(() => {
        stateRef.current = {
          findQuery,
          promptHold,
          keptRows: keptRows.saved,
          noticesCount: notices.length,
          errorText: composerError?.text ?? null,
          setFindQuery,
          setPromptHold,
          setNotice,
          reportError: (text) => reportComposerError(text)
        }
      })
      return <div data-mount={mounted}>{sessionId}</div>
    }

    function Harness({ active }: { active: 'a' | 'b' }) {
      const tab = active === 'a' ? tabA : tabB
      const sessionId = active === 'a' ? 'session-a' : 'session-b'
      return (
        <NativeChatViewTabContext value={tab}>
          <NativeChatPaneLifetime isVisible conversationKey={tab.conversation}>
            <Probe sessionId={sessionId} />
          </NativeChatPaneLifetime>
        </NativeChatViewTabContext>
      )
    }

    const view = render(<Harness active="a" />)
    expect(mounts).toBe(1)
    expect(acquired).toEqual(['session-a'])
    expect(stateRef.current?.keptRows).toEqual({ width: 600, rows: ['a-1'] })

    act(() => {
      stateRef.current?.setFindQuery('needle-a')
      stateRef.current?.setPromptHold('prompt-a:1')
      stateRef.current?.setNotice('attachment warning a')
      stateRef.current?.reportError('send error a')
    })
    expect(stateRef.current?.findQuery).toBe('needle-a')
    expect(stateRef.current?.promptHold).toBe('prompt-a:1')
    expect(stateRef.current?.noticesCount).toBe(1)
    expect(stateRef.current?.errorText).toBe('send error a')

    // Swap to chat B without unmounting the slot.
    view.rerender(<Harness active="b" />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(mounts).toBe(1)
    expect(acquired).toEqual(['session-a', 'session-b'])
    expect(disposed).toEqual(['session-a'])
    expect(stateRef.current?.findQuery).toBe('')
    expect(stateRef.current?.promptHold).toBeNull()
    expect(stateRef.current?.keptRows).toEqual({ width: 600, rows: ['b-1'] })
    expect(stateRef.current?.noticesCount).toBe(0)
    expect(stateRef.current?.errorText).toBeNull()

    // Swap back to chat A: its tab-kept find query, prompt hold, and kept rows return intact.
    view.rerender(<Harness active="a" />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(mounts).toBe(1)
    expect(disposed).toEqual(['session-a', 'session-b'])
    expect(stateRef.current?.findQuery).toBe('needle-a')
    expect(stateRef.current?.promptHold).toBe('prompt-a:1')
    expect(stateRef.current?.keptRows).toEqual({ width: 600, rows: ['a-1'] })

    view.unmount()
    releaseNativeChatViewTabs(['tab-a', 'tab-b'])
    vi.restoreAllMocks()
  })

  it('disposes outgoing lifetime effects before incoming effects run so mounted and presentation refs survive swaps', async () => {
    const events: string[] = []
    const refs: {
      mounted: { current: boolean } | null
      presentation: { current: string | null } | null
    } = { mounted: null, presentation: null }

    function SlotChild({ sessionId }: { sessionId: string }) {
      const mountedRef = useNativeChatPaneMountedRef()
      const presentationRef = useRef<string | null>(null)
      useNativeChatPaneLifetimeEffect(
        useCallback(() => {
          events.push(`setup:${sessionId}`)
          presentationRef.current = sessionId
          return () => {
            events.push(`dispose:${sessionId}`)
            presentationRef.current = null
          }
        }, [sessionId])
      )
      refs.mounted = mountedRef
      refs.presentation = presentationRef
      return null
    }

    const view = render(
      <NativeChatPaneLifetime isVisible conversationKey="local:session-a">
        <SlotChild sessionId="session-a" />
      </NativeChatPaneLifetime>
    )
    expect(refs.mounted?.current).toBe(true)
    expect(refs.presentation?.current).toBe('session-a')

    view.rerender(
      <NativeChatPaneLifetime isVisible conversationKey="local:session-b">
        <SlotChild sessionId="session-b" />
      </NativeChatPaneLifetime>
    )
    await act(async () => {
      await Promise.resolve()
    })

    expect(events).toEqual(['setup:session-a', 'dispose:session-a', 'setup:session-b'])
    expect(refs.mounted?.current).toBe(true)
    expect(refs.presentation?.current).toBe('session-b')
    view.unmount()
  })
})
