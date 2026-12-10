// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getBotGroupThreadsKey,
  getLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store'
import { pruneBotSidebarChildren, setBotSidebarChildren } from './bot-sidebar-child-presence'
import { useBotCollapseAll, type BotCollapseAll } from './use-bot-collapse-all'

type Entries = Parameters<typeof useBotCollapseAll>[0]

describe('useBotCollapseAll', () => {
  const initialAppState = useAppStore.getInitialState()

  beforeEach(() => {
    Reflect.set(window, 'api', { ui: { set: async () => {} } })
    useAppStore.setState(initialAppState, true)
    useAppStore.setState({ collapsedGroups: new Set<string>() })
    pruneBotSidebarChildren(new Set())
  })

  afterEach(() => {
    cleanup()
    pruneBotSidebarChildren(new Set())
    useAppStore.setState(initialAppState, true)
    Reflect.deleteProperty(window, 'api')
  })

  it('transitions NONE/SOME/ALL for groups with threads vs threadless groups alongside bots', () => {
    setBotSidebarChildren('local/pm', { chats: true, workspaces: false, available: true })
    setBotSidebarChildren('local/qa', { chats: false, workspaces: false, available: true })

    let latest: BotCollapseAll | null = null
    function Harness({
      entries,
      savedEntries = entries
    }: {
      entries: Entries
      savedEntries?: Entries
    }): null {
      latest = useBotCollapseAll(entries, savedEntries)
      return null
    }

    const groupG = { kind: 'group' as const, group: { id: 'grp-g', threads: [{ id: 't1' }] } }
    const groupH = { kind: 'group' as const, group: { id: 'grp-h', threads: [{ id: 'h1' }] } }
    const groupEmpty = { kind: 'group' as const, group: { id: 'grp-empty', threads: [] } }
    const foldableBot = { kind: 'bot' as const, id: 'local/pm', home: { id: 'fw-pm' } }
    const emptyBot = { kind: 'bot' as const, id: 'local/qa', home: { id: 'fw-qa' } }

    const { rerender } = render(<Harness entries={[groupG, groupH, groupEmpty, foldableBot]} />)
    expect(latest).not.toBeNull()
    expect(latest!.allCollapsed).toBe(false)

    act(() => {
      latest!.toggle()
    })
    const collapsed = useAppStore.getState().collapsedGroups
    expect(collapsed.has(getBotGroupThreadsKey('grp-g'))).toBe(true)
    expect(collapsed.has(getBotGroupThreadsKey('grp-h'))).toBe(true)
    expect(collapsed.has(getLineageGroupKey(folderWorkspaceKey('fw-pm')))).toBe(true)
    expect(collapsed.has(getBotGroupThreadsKey('grp-empty'))).toBe(false)
    expect(latest!.allCollapsed).toBe(true)

    act(() => {
      latest!.toggle()
    })
    const expanded = useAppStore.getState().collapsedGroups
    expect(expanded.has(getBotGroupThreadsKey('grp-g'))).toBe(false)
    expect(expanded.has(getBotGroupThreadsKey('grp-h'))).toBe(false)
    expect(expanded.has(getLineageGroupKey(folderWorkspaceKey('fw-pm')))).toBe(false)
    expect(latest!.allCollapsed).toBe(false)

    // Only a group with threads can fold -> SOME, toggles to ALL and back.
    rerender(<Harness entries={[groupG, groupEmpty, emptyBot]} />)
    expect(latest).not.toBeNull()
    expect(latest!.allCollapsed).toBe(false)
    act(() => {
      latest!.toggle()
    })
    expect(latest!.allCollapsed).toBe(true)

    // Hidden saved foldable group still folded while no listed entry is foldable -> ALL, unfolds to NONE.
    rerender(
      <Harness entries={[groupEmpty, emptyBot]} savedEntries={[groupG, groupEmpty, emptyBot]} />
    )
    expect(latest).not.toBeNull()
    expect(latest!.allCollapsed).toBe(true)
    act(() => {
      latest!.toggle()
    })
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey('grp-g'))).toBe(false)
    expect(latest).toBeNull()
  })
})
