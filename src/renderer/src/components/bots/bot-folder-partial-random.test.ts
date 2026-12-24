import { expect, it } from 'vitest'
import { planFolderDrop } from './bot-folder-drop-plan'
import { folderLayoutHere } from './bot-folder-partial-view'
import { applyFolderReorderDrop, manualDropBase, type DropOrder } from './bot-folder-reorder-drop'
import {
  arrangeFolders,
  isFolderKey,
  moveToFolder,
  readFolderLayout,
  type FolderLayout
} from './bot-sidebar-folders'

const EVERY = [...'abcdefghijkl']
const item = (id: string) => ({ id })

const idOf = (row: string): string => row.split('/')[1]!
const parentOf = (row: string): string => row.split('/')[0]!

/** Rows in Manual order as folder/id, with each folder's own row. */
const rows = (layout: FolderLayout, ids: readonly string[]): string[] => {
  const open = { ...layout, folders: layout.folders.map((f) => ({ ...f, folded: false })) }
  const { rows, byKey } = arrangeFolders(ids.map(item), open, true)
  return rows.map(({ id }) => `${byKey.get(id)?.id ?? ''}/${id}`)
}

function random(seed: number) {
  let state = seed
  const below = (limit: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
  const shuffle = <T>(list: readonly T[]): T[] =>
    list
      .map((value) => ({ value, at: below(1e6) }))
      .sort((a, b) => a.at - b.at)
      .map(({ value }) => value)
  return { below, shuffle, pick: <T>(list: readonly T[]): T => list[below(list.length)]! }
}

function randomLayout({ below, shuffle }: ReturnType<typeof random>): FolderLayout {
  const keys = shuffle(EVERY)
  const folders = ['X', 'Y', 'Z'].map((id) => ({
    id,
    name: id,
    icon: 'Layers',
    keys: keys.splice(0, below(4))
  }))
  // Some loose rows were never placed.
  const loose = below(3)
    ? shuffle([...keys.slice(below(4)), 'folder:X', 'folder:Y', 'folder:Z'])
    : []
  return readFolderLayout(JSON.stringify({ folders, loose }))
}

type Drop = { keys: string[]; target: Parameters<typeof planFolderDrop>[1]; manual: boolean }
/** As the two drop handlers save it. */
function drop(
  layout: FolderLayout,
  { keys, target, manual }: Drop,
  order: DropOrder
): FolderLayout {
  if (isFolderKey(keys[0]!)) {
    return applyFolderReorderDrop(layout, keys[0]!, target.relativeTo!, target.after!, {
      manual,
      ...order
    }).layout
  }
  const plan = planFolderDrop(layout, target, keys, manual)
  const from = plan.switchesToManual
    ? manualDropBase(layout, order)
    : { base: layout, order: order.savedOrder }
  return moveToFolder(from.base, keys, plan.place, from.order)
}

/** The drop on a plain list of folder/id rows. */
function dropInRows(list: string[], keys: readonly string[], relativeTo: string, after: boolean) {
  const moves = (row: string) =>
    keys.includes(idOf(row)) || keys.includes(`folder:${parentOf(row)}`)
  const rest = list.filter((row) => !moves(row))
  const anchor = rest.findIndex((row) => idOf(row) === relativeTo)
  const parent = parentOf(rest[anchor]!)
  // A folder's rows follow it.
  let at = anchor + Number(after)
  while (after && isFolderKey(relativeTo) && parentOf(rest[at] ?? '/') === relativeTo.slice(7)) {
    at++
  }
  const moved = isFolderKey(keys[0]!) ? list.filter(moves) : keys.map((key) => `${parent}/${key}`)
  return rest.toSpliced(at, 0, ...moved)
}

it('changes only the order of the rows a window shows', () => {
  let changed = 0
  for (let seed = 1; seed <= 400; seed++) {
    const { below, shuffle, pick } = random(seed)
    const layout = randomLayout({ below, shuffle, pick })
    const here = EVERY.filter(() => below(2))
    const view = folderLayoutHere(layout, here.map(item), new Set())
    const folders = view.folders.map(({ id }) => `folder:${id}`)
    const parent = (id: string) => layout.folders.find((f) => f.keys.includes(id))?.id ?? ''
    const shown = shuffle(here)
    const movesFolder = folders.length > 0 && below(3) === 0
    const keys = movesFolder ? [pick(folders)] : shuffle(here).slice(0, 1 + below(2))
    const anchors = [
      ...(movesFolder ? folders : []),
      ...here.filter((id) => !movesFolder || !parent(id))
    ].filter((id) => !keys.includes(id))
    if (anchors.length === 0 || keys.length === 0) {
      continue
    }
    const target = { relativeTo: pick(anchors), after: below(2) === 0 }
    const manual = below(2) === 0
    // Bots of other windows may not be loaded; then only those here may be placed.
    const loaded = below(2) === 0
    const result = drop(
      layout,
      { keys, target, manual },
      {
        savedOrder: loaded ? EVERY : here,
        visibleOrder: [...folders, ...shown],
        partial: true
      }
    )
    changed += Number(result !== layout)

    const inView = (row: string) => [...folders, ...here].includes(idOf(row))
    // A folder can't be saved above bots that were never placed and aren't loaded.
    const others = (list: FolderLayout) =>
      ['', 'X', 'Y', 'Z'].map((folder) =>
        rows(list, EVERY).filter(
          (row) => parentOf(row) === folder && !inView(row) && (loaded || !isFolderKey(idOf(row)))
        )
      )
    expect(others(result), `seed ${seed}`).toEqual(others(layout))

    const sameFolder = keys.every((id) => parent(id) === parent(target.relativeTo))
    const switches = !manual && (movesFolder ? !isFolderKey(target.relativeTo) : sameFolder)
    if (!manual && !movesFolder && !sameFolder) {
      // Joins the folder at its end.
      continue
    }
    const asShown = [
      ...folders.flatMap((folder) => [
        `/${folder}`,
        ...shown
          .filter((id) => `folder:${parent(id)}` === folder)
          .map((id) => `${parent(id)}/${id}`)
      ]),
      ...shown.filter((id) => !parent(id)).map((id) => `/${id}`)
    ]
    const before = switches ? asShown : rows(view, here)
    const expected = dropInRows(before, keys, target.relativeTo, target.after)
    if (expected.join() !== before.join()) {
      expect(rows(result, EVERY).filter(inView), `seed ${seed}`).toEqual(expected)
    }
  }
  expect(changed).toBeGreaterThan(100)
})
