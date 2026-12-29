import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import {
  paneChordDirection,
  stepGroup,
  stepTabAcrossGroups,
  type GroupTabs
} from './tab-cycle-across-groups'

const chat = (id: string) => ({ type: 'agent-session' as const, id, tabId: id })
const terminal = (id: string) => ({ type: 'terminal' as const, id, tabId: id })
const browser = (id: string) => ({ type: 'browser' as const, id, tabId: id })

// Two side-by-side panes of native chats (as a custom ACP agent's), with a terminal and a browser.
const groups: GroupTabs[] = [
  { groupId: 'left', tabs: [chat('chat-a'), terminal('term-1'), chat('chat-b')] },
  { groupId: 'right', tabs: [browser('web-1'), chat('chat-c'), chat('chat-d')] }
]
const step = (groupId: string, tabId: string, direction: number, type: 'agent-session' | null) =>
  stepTabAcrossGroups(groups, { groupId, tabId }, direction, type)

describe('stepTabAcrossGroups', () => {
  it('runs from a pane’s last tab into the next pane’s first, and back, wrapping', () => {
    expect(step('left', 'chat-b', 1, null)).toEqual({ groupId: 'right', tab: browser('web-1') })
    expect(step('right', 'web-1', -1, null)).toEqual({ groupId: 'left', tab: chat('chat-b') })
    expect(step('right', 'chat-d', 1, null)).toEqual({ groupId: 'left', tab: chat('chat-a') })
    expect(step('left', 'chat-a', -1, null)).toEqual({ groupId: 'right', tab: chat('chat-d') })
    expect(step('left', 'chat-a', 1, null)).toEqual({ groupId: 'left', tab: terminal('term-1') })
  })

  it('skips other types across panes too for same-type switching', () => {
    expect(step('left', 'chat-b', 1, 'agent-session')).toEqual({
      groupId: 'right',
      tab: chat('chat-c')
    })
    expect(step('right', 'chat-c', -1, 'agent-session')).toEqual({
      groupId: 'left',
      tab: chat('chat-b')
    })
  })
})

describe('stepGroup', () => {
  it('steps between panes in reading order, wrapping', () => {
    // Left pane beside a right column split top and bottom: left, top right, bottom right.
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top-right' },
        second: { type: 'leaf', groupId: 'bottom-right' }
      }
    }
    const order = [...collectTabGroupLayoutGroupIds(layout)]
    expect(order).toEqual(['left', 'top-right', 'bottom-right'])
    expect(stepGroup(order, 'top-right', 1)).toBe('bottom-right')
    expect(stepGroup(order, 'bottom-right', 1)).toBe('left')
    expect(stepGroup(order, 'left', -1)).toBe('bottom-right')
    expect(stepGroup(['only'], 'only', 1)).toBeNull()
  })
})

describe('paneChordDirection', () => {
  const chord = { inTerminal: false, inCodeEditor: false, settingOn: true, previous: false }
  it('leaves the key alone when there is no other pane to move to', () => {
    expect(paneChordDirection({ ...chord, paneCount: 1, next: true })).toBeNull()
    expect(paneChordDirection({ ...chord, paneCount: 2, next: true })).toBe(1)
    expect(paneChordDirection({ ...chord, paneCount: 2, next: false, previous: true })).toBe(-1)
    expect(
      paneChordDirection({ ...chord, paneCount: 2, next: true, inCodeEditor: true })
    ).toBeNull()
  })
})
