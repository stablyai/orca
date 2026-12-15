import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveHorizontalTabGroupId } from './tab-group-focus'

const groups = (...ids: string[]) => ids.map((id) => ({ id }))

describe('resolveHorizontalTabGroupId', () => {
  it('returns null when there is only one live group or only a vertical split', () => {
    expect(
      resolveHorizontalTabGroupId({
        layout: { type: 'leaf', groupId: 'g1' },
        groups: groups('g1'),
        activeGroupId: 'g1',
        direction: 'right'
      })
    ).toBeNull()

    const verticalOnly: TabGroupLayoutNode = {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', groupId: 'top' },
      second: { type: 'leaf', groupId: 'bottom' }
    }
    expect(
      resolveHorizontalTabGroupId({
        layout: verticalOnly,
        groups: groups('top', 'bottom'),
        activeGroupId: 'top',
        direction: 'right'
      })
    ).toBeNull()
    expect(
      resolveHorizontalTabGroupId({
        layout: verticalOnly,
        groups: groups('top', 'bottom'),
        activeGroupId: 'bottom',
        direction: 'left'
      })
    ).toBeNull()
  })

  it('navigates left and right across a two-column split and stops at outer edges', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    }
    const live = groups('left', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('right')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'left'
      })
    ).toBe('left')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'left'
      })
    ).toBeNull()
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'right'
      })
    ).toBeNull()
  })

  it('steps column by column across a three-column horizontal split', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'middle' },
        second: { type: 'leaf', groupId: 'right' }
      }
    }
    const live = groups('left', 'middle', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('middle')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'middle',
        direction: 'right'
      })
    ).toBe('right')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'right',
        direction: 'left'
      })
    ).toBe('middle')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'middle',
        direction: 'left'
      })
    ).toBe('left')
  })

  it('prefers the vertically aligned neighbor across nested splits and prunes stale leaves', () => {
    const asymmetric: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'stale' },
        second: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', groupId: 'top-right' },
          second: { type: 'leaf', groupId: 'bottom-right' }
        }
      }
    }
    const asymmetricLive = groups('left', 'top-right', 'bottom-right')

    expect(
      resolveHorizontalTabGroupId({
        layout: asymmetric,
        groups: asymmetricLive,
        activeGroupId: 'left',
        direction: 'right'
      })
    ).toBe('top-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: asymmetric,
        groups: asymmetricLive,
        activeGroupId: 'bottom-right',
        direction: 'left'
      })
    ).toBe('left')

    const grid: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top-left' },
        second: { type: 'leaf', groupId: 'bottom-left' }
      },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top-right' },
        second: { type: 'leaf', groupId: 'bottom-right' }
      }
    }
    const gridLive = groups('top-left', 'bottom-left', 'top-right', 'bottom-right')

    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'top-left',
        direction: 'right'
      })
    ).toBe('top-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'bottom-left',
        direction: 'right'
      })
    ).toBe('bottom-right')
    expect(
      resolveHorizontalTabGroupId({
        layout: grid,
        groups: gridLive,
        activeGroupId: 'bottom-right',
        direction: 'left'
      })
    ).toBe('bottom-left')
  })

  it('falls back to the leftmost or rightmost group when activeGroupId is missing', () => {
    const layout: TabGroupLayoutNode = {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    }
    const live = groups('left', 'right')

    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: 'gone',
        direction: 'left'
      })
    ).toBe('left')
    expect(
      resolveHorizontalTabGroupId({
        layout,
        groups: live,
        activeGroupId: undefined,
        direction: 'right'
      })
    ).toBe('right')
  })
})
