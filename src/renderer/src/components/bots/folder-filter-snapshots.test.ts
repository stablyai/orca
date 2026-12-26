import { describe, expect, it } from 'vitest'
import {
  NO_FILTER,
  colSnapshot,
  leaveSources,
  targetFolds,
  type FoldSnap,
  type FolderFilterState
} from './folder-filter-state'

/** Folder-fold maps as plain objects, so an expectation reads as the folds it means. */
const asObject = (snap: ReadonlyMap<string, boolean> | null | undefined): Record<string, boolean> =>
  Object.fromEntries(snap ?? [])

/** A filtered state carrying the per-source snapshots (S-FOLD-1: S0_N, S0_G, S0_F(a)). */
function filtering(opts: {
  global: boolean
  folders: string[]
  snapN?: FoldSnap | null
  snapG?: FoldSnap | null
  snapF?: Record<string, FoldSnap>
  col?: boolean
}): FolderFilterState {
  return {
    global: opts.global,
    folders: new Set(opts.folders),
    snapN: opts.snapN ?? null,
    snapG: opts.snapG ?? null,
    snapF: new Map(Object.entries(opts.snapF ?? {})),
    col: opts.col ?? false,
    pending: null
  }
}

// Fixture: a and c hold a working bot; b does not.
//   N  = before any filter: a folded, b open, c folded
//   G  = G opens every hit folder (a and c): all open
//   FA = F(a) opens a only: a open, b stays open, c stays folded
const N: FoldSnap = new Map([
  ['a', true],
  ['b', false],
  ['c', true]
])
const G: FoldSnap = new Map([
  ['a', false],
  ['b', false],
  ['c', false]
])
const FA: FoldSnap = new Map([
  ['a', false],
  ['b', false],
  ['c', true]
])
// G's hit folders, the replay ids a still-active G unfolds (folder-level only, S-DOT-2 / S-FOLD-7).
const HITS = new Set(['a', 'c'])

describe('targetFolds: base everywhere, then the replayed sources opened (S-FOLD-2)', () => {
  it('opens exactly the replay ids on top of the snapshot and leaves the rest at the snapshot', () => {
    const target = targetFolds({ base: N, replay: new Set(['a']) })
    expect(asObject(target)).toEqual({ a: false, b: false, c: true })
  })

  it('counter-case: a folder not replayed stays folded as in the base (it is not remembered open)', () => {
    // c was unfolded by G; leaving back to F(a) replays only a → c is folded again.
    const target = targetFolds({ base: N, replay: new Set(['a']) })
    expect(target.get('c')).toBe(true)
    // A replay id absent from the snapshot still opens (targetFolds has no id set to hide behind).
    const partial = targetFolds({ base: new Map([['a', true]]), replay: new Set(['a', 'zz']) })
    expect(asObject(partial)).toEqual({ a: false, zz: false })
  })
})

describe('colSnapshot: COL is every known folder folded (S-COL-10 / R17)', () => {
  it('names every folder of every source, all true', () => {
    const col = colSnapshot([N, G, FA, new Map([['d', false]])])
    expect(asObject(col)).toEqual({ a: true, b: true, c: true, d: true })
  })

  it('ignores absent snapshots and yields an empty map when there is nothing to rewrite', () => {
    expect(colSnapshot([null, undefined, new Map()]).size).toBe(0)
  })
})

describe('leaveSources: one source exits, its own snapshot is restored and active sources replay (S-FOLD-1/2/6/7/9)', () => {
  it('G+F(a) → F(a) (leaving G): base is S0_G, replay is the still-active F(a) only — S-FOLD-6', () => {
    // O15 sequence: N → 黄圈 a (F(a), S0_F(a) = N, a opens) → 黄点 (G+F(a); S0_G = FA, G opens c too).
    const state = filtering({ global: true, folders: ['a'], snapN: N, snapG: FA, snapF: { a: N } })
    const left = leaveSources(state, { global: false, folders: new Set(['a']) }, new Set())
    expect(asObject(left.write!.base)).toEqual(asObject(FA))
    expect([...left.write!.replay]).toEqual(['a'])
    // S-FOLD-6: after restore+replay the target is S0_G with a open; c (opened only by G) folds back.
    expect(asObject(targetFolds(left.write!))).toEqual({ a: false, b: false, c: true })
    expect(targetFolds(left.write!).get('c')).toBe(true)
    // S-FOLD-9: snapG cleared; snapF(a) and snapN kept; still filtering, so no S0_N restore.
    expect(left.state.snapG).toBeNull()
    expect([...left.state.snapF!.keys()]).toEqual(['a'])
    expect(left.state.snapN).toEqual(N)
    expect(left.state.global).toBe(false)
    expect([...left.state.folders]).toEqual(['a'])
  })

  it('G+F(a) → G (leaving F(a)): base is S0_F(a) (the G folds), replay is G hits + F folders — S-FOLD-7', () => {
    // Entered from G: S0_F(a) = G folds. Leaving F(a) keeps G unfolded on its hit folders.
    const state = filtering({ global: true, folders: ['a'], snapN: N, snapG: G, snapF: { a: G } })
    const left = leaveSources(state, { global: true, folders: new Set() }, HITS)
    expect(asObject(left.write!.base)).toEqual(asObject(G))
    expect([...left.write!.replay].sort()).toEqual(['a', 'c'])
    expect(asObject(targetFolds(left.write!))).toEqual({ a: false, b: false, c: false })
    // Only F(a)'s snapshot is dropped; the active G keeps its own.
    expect(left.state.snapG).toEqual(G)
    expect(left.state.snapF!.size).toBe(0)
    expect(left.state.global).toBe(true)
  })

  it('G+F(a)+F(b) → G+F(a): leaving F(b) restores S0_F(b) and replays G hits + the still-active F(a)', () => {
    const state = filtering({
      global: true,
      folders: ['a', 'b'],
      snapN: N,
      snapG: G,
      snapF: { a: G, b: FA }
    })
    const left = leaveSources(state, { global: true, folders: new Set(['a']) }, HITS)
    // Left source is b: base = S0_F(b) = FA; replay = G hits (a, c) ∪ active F(a) (a).
    expect(asObject(left.write!.base)).toEqual(asObject(FA))
    expect([...left.write!.replay].sort()).toEqual(['a', 'c'])
    // S-FOLD-9: only b's snapshot is dropped; S0_N, S0_G and S0_F(a) stay.
    expect(left.state.snapN).toEqual(N)
    expect(left.state.snapG).toEqual(G)
    expect([...left.state.snapF!.keys()]).toEqual(['a'])
  })

  it('F(a)+F(b) → F(a): leaving F(b) restores S0_F(b) and replays the still-active F(a) only', () => {
    const state = filtering({ global: false, folders: ['a', 'b'], snapN: N, snapF: { a: FA, b: FA } })
    const left = leaveSources(state, { global: false, folders: new Set(['a']) }, new Set())
    expect(asObject(left.write!.base)).toEqual(asObject(FA))
    expect([...left.write!.replay]).toEqual(['a'])
    expect(asObject(targetFolds(left.write!))).toEqual({ a: false, b: false, c: true })
    expect([...left.state.snapF!.keys()]).toEqual(['a'])
    expect(left.state.snapF!.get('a')).toEqual(FA)
  })

  it('R18: after 全部收起 (col) a one-source exit replays nothing — base only', () => {
    const col: FoldSnap = new Map([
      ['a', true],
      ['b', true],
      ['c', true]
    ])
    const state = filtering({
      global: true,
      folders: ['a'],
      snapN: col,
      snapG: col,
      snapF: { a: col },
      col: true
    })
    const left = leaveSources(state, { global: true, folders: new Set() }, HITS)
    expect(left.write!.replay.size).toBe(0)
    expect(asObject(targetFolds(left.write!))).toEqual({ a: true, b: true, c: true })
  })

  it('counter-case: without col, the same exit replays G hits (proves the replay is what R18 suppresses)', () => {
    const state = filtering({ global: true, folders: ['a'], snapN: N, snapG: G, snapF: { a: G } })
    const left = leaveSources(state, { global: true, folders: new Set() }, HITS)
    expect([...left.write!.replay].sort()).toEqual(['a', 'c'])
  })

  it('last source exits → N: restores S0_N and drops every snapshot (S-FOLD-2 / S-FOLD-9)', () => {
    const state = filtering({ global: false, folders: ['a'], snapN: N, snapF: { a: FA } })
    const left = leaveSources(state, { global: false, folders: new Set() }, new Set())
    expect(asObject(left.write!.base)).toEqual(asObject(N))
    expect(left.write!.replay.size).toBe(0)
    expect(left.state.snapN).toBeNull()
    expect(left.state.snapG).toBeNull()
    expect(left.state.snapF!.size).toBe(0)
    expect(left.state.pending).toEqual(left.write)
    expect(left.state.global).toBe(false)
    expect(left.state.folders.size).toBe(0)
  })

  it('counter-case: returning to N restores S0_N, never the last exited source snapshot (R15=A)', () => {
    // S0_F(a) = FA differs from S0_N = N (a was opened by the filter). Back to N must be S0_N.
    const state = filtering({ global: false, folders: ['a'], snapN: N, snapF: { a: FA } })
    const left = leaveSources(state, { global: false, folders: new Set() }, new Set())
    expect(asObject(left.write!.base)).toEqual(asObject(N))
    expect(asObject(left.write!.base)).not.toEqual(asObject(FA))
  })

  it('back to N without any S0_N (defensive) yields no write', () => {
    const state = filtering({ global: true, folders: [], snapN: null, snapG: G })
    const left = leaveSources(state, { global: false, folders: new Set() }, new Set())
    expect(left.write).toBeNull()
  })

  it('NO_FILTER carries no snapshots and is not filtering', () => {
    expect(NO_FILTER.snapN).toBeNull()
    expect(NO_FILTER.snapG).toBeNull()
    expect(NO_FILTER.snapF!.size).toBe(0)
    expect(NO_FILTER.col).toBe(false)
  })
})
