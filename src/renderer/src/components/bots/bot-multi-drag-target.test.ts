import { describe, expect, it } from 'vitest'
import { planFolderDrop } from './bot-folder-drop-plan'
import {
  findBotDropSlot,
  findBotDropTarget,
  keepBotDropTarget,
  type BotRowBox
} from './bot-multi-drag-target'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'

// folder f [a b], then c d e, 40px a row. `c` is grabbed; the rest of the selection has left the list.
const layout: FolderLayout = {
  folders: [{ id: 'f', name: 'f', icon: 'Box', folded: false, keys: ['a', 'b'] }],
  loose: ['folder:f', 'c', 'd', 'e']
}
const boxes = (...ids: string[]): BotRowBox[] =>
  ids.map((id, index) => ({ id, top: index * 40, height: 40 }))
const rows = boxes('folder:f', 'a', 'b', 'c', 'd', 'e')

/** What a drop at `y` draws (slot, rows that leave) and what it saves. */
function drop(y: number, keys: string[], manual: boolean, list = rows) {
  const staying = list.filter(({ id }) => id === 'c' || !keys.includes(id))
  const target = findBotDropTarget(boxes(...staying.map(({ id }) => id)), y, 'c', layout)
  if (!target) {
    return null
  }
  const { place, moving } = planFolderDrop(layout, target, keys, manual)
  const saved = moveToFolder(layout, keys, place, ['c', 'd', 'e'])
  return {
    slot: findBotDropSlot(list, place, layout),
    moving: [...moving].join(''),
    folder: saved.folders[0]!.keys.join(''),
    loose: saved.loose.filter((key) => key !== 'folder:f').join('')
  }
}

describe('dragging several bots', () => {
  it('lands the group at the slot it opened', () => {
    // f a b c e, over the lower half of e.
    expect(drop(195, ['c', 'd'], true)).toEqual({
      slot: 6,
      moving: 'cd',
      folder: 'ab',
      loose: 'ecd'
    })
    // f b c d e, over the upper half of b: into the folder, before b.
    expect(drop(45, ['a', 'c'], true)).toEqual({
      slot: 2,
      moving: 'ac',
      folder: 'acb',
      loose: 'de'
    })
    // Just below the last row of the shorter list is still its end.
    expect(drop(210, ['c', 'd'], true)?.slot).toBe(6)
    expect(drop(260, ['c', 'd'], true)).toBeNull()
  })

  it('opens no slot under an automatic sort when bots join or leave a folder', () => {
    expect(drop(195, ['b', 'c'], false)).toMatchObject({ slot: null, moving: 'b', folder: 'a' })
    // Inside one container the drop does keep its place, by switching to Manual.
    expect(drop(195, ['c', 'd'], false)).toMatchObject({ slot: 6, loose: 'ecd' })
  })

  it('leaves a bot already in the folder where it is', () => {
    expect(drop(20, ['b', 'c'], true)).toEqual({
      slot: null,
      moving: 'c',
      folder: 'abc',
      loose: 'de'
    })
  })

  it('keeps its slot when the bot beside it disappears mid-drag', () => {
    // After d, which is before e.
    const target = findBotDropTarget(rows, 195, 'c', layout)!
    expect(target).toMatchObject({ relativeTo: 'd', after: true })
    const without = (...ids: string[]) => rows.filter(({ id }) => !ids.includes(id))
    expect(keepBotDropTarget(target, without('d'))).toMatchObject({ relativeTo: 'e', after: false })
    expect(keepBotDropTarget(target, without('d', 'e'))).toBeNull()
  })

  it('places a sibling drop after the entire expanded subtree', () => {
    const nested: FolderLayout = {
      folders: [
        { ...layout.folders[0]!, keys: ['folder:child', 'b'] },
        { id: 'child', name: 'Child', icon: 'Box', folded: false, keys: ['a'] }
      ],
      loose: []
    }
    const tree = boxes('folder:f', 'folder:child', 'a', 'b', 'c', 'd')
    expect(findBotDropSlot(tree, { relativeTo: 'folder:f', after: true }, nested)).toBe(4)
  })
})
