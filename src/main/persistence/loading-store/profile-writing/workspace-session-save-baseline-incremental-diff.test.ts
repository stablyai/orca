import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  applyProfileStateDomainPatch,
  prepareProfileStateDomainPatches
} from '../../profile-state/documents/profile-state-domain-patches'
import { savedEntryJsonEqual } from './saved-entry-json-equality'
import { WorkspaceSessionSaveBaseline } from './workspace-session-save-baseline'
import { structuralEntryHash } from './workspace-session-save-baseline-entry-hash'
import type { SavedNode } from './workspace-session-save-baseline-node'

const DOMAIN = 'workspaceSession'

function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0
    return state / 0x100000000
  }
}

type Rand = () => number
const pick = <T>(rand: Rand, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!

function randomValue(rand: Rand, depth: number): unknown {
  const roll = rand()
  if (depth <= 0 || roll < 0.45) {
    return pick(rand, [
      'a',
      'x'.repeat(40),
      '',
      0,
      -0,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      true,
      false,
      null,
      undefined,
      () => 1,
      Number.NEGATIVE_INFINITY,
      Symbol('s')
    ])
  }
  if (roll < 0.7) {
    return Array.from({ length: Math.floor(rand() * 4) }, () => randomValue(rand, depth - 1))
  }
  const record: Record<string, unknown> = {}
  for (let i = Math.floor(rand() * 4); i > 0; i--) {
    record[pick(rand, ['p', 'q', 'r', 's', 'title'])] = randomValue(rand, depth - 1)
  }
  return record
}

// Fresh copy that JSON.stringify writes identically (what an IPC clone delivers).
function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneValue)
  }
  if (value instanceof Date) {
    return new Date(value.getTime())
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneValue(child)]))
  }
  return value
}

// A copy that may differ only in JSON-invisible ways, or in one visible way.
function perturb(rand: Rand, value: unknown, depth = 0): unknown {
  const roll = rand()
  if (roll < 0.08) {
    return randomValue(rand, 2)
  }
  if (Array.isArray(value)) {
    const copy = value.map((child) => perturb(rand, child, depth + 1))
    if (rand() < 0.05) {
      return copy.toReversed()
    }
    return copy
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    let entries = Object.entries(value).map(([key, child]): [string, unknown] => [
      key,
      perturb(rand, child, depth + 1)
    ])
    if (rand() < 0.05) {
      entries = entries.toReversed()
    }
    if (rand() < 0.05) {
      entries.push(['omitted', undefined])
    }
    return Object.fromEntries(entries)
  }
  if (typeof value === 'number' && Number.isNaN(value) && roll < 0.2) {
    return null
  }
  return value
}

describe('savedEntryJsonEqual', () => {
  it('matches JSON.stringify equality on random values and near-copies', () => {
    const rand = rng(7)
    let equalCases = 0
    for (let i = 0; i < 20_000; i++) {
      const a = randomValue(rand, 4)
      const b = rand() < 0.5 ? cloneValue(a) : perturb(rand, a)
      const expected = JSON.stringify(a) === JSON.stringify(b)
      equalCases += expected ? 1 : 0
      expect(savedEntryJsonEqual(a, b), JSON.stringify([a, b])).toBe(expected)
      expect(savedEntryJsonEqual(b, a)).toBe(expected)
    }
    expect(equalCases).toBeGreaterThan(5_000)
  })
})

describe('savedEntryJsonEqual edge cases', () => {
  const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

  it('never reports equal when a toJSON makes the output differ', () => {
    const toJsonArray = (value: string): number[] => Object.assign([1], { toJSON: () => value })
    class LabeledArray extends Array<number> {
      toJSON(): string {
        return 'labeled'
      }
    }
    const keyed = (v: number) => ({ v, toJSON: (key: string) => (key ? v : null) })
    const cases: [unknown, unknown][] = [
      [toJsonArray('foo'), [1]],
      [toJsonArray('foo'), toJsonArray('bar')],
      [LabeledArray.from([1]), [1]],
      [{ k: keyed(1) }, { k: keyed(2) }],
      [[keyed(1)], [keyed(2)]]
    ]
    for (const [a, b] of cases) {
      expect(sameJson(a, b)).toBe(false)
      expect(savedEntryJsonEqual(a, b)).toBe(false)
      expect(savedEntryJsonEqual(b, a)).toBe(false)
    }
  })

  it('treats toJSON values and boxed primitives as changed even when the output matches', () => {
    const date = new Date(1_700_000_000_000)
    const cases: [unknown, unknown][] = [
      [date, new Date(date.getTime())],
      [date, date.toISOString()],
      [{ x: { toJSON: () => undefined }, y: 1 }, { y: 1 }],
      [new Number(1), 1],
      [new String('a'), 'a']
    ]
    for (const [a, b] of cases) {
      expect(sameJson(a, b)).toBe(true)
      expect(savedEntryJsonEqual(a, b)).toBe(false)
    }
  })

  it('matches JSON.stringify on sparse arrays, non-finite numbers, symbols, null prototypes and deep nesting', () => {
    const sparse: unknown[] = [1]
    sparse[2] = 3
    const nullProto = Object.assign(Object.create(null), { a: 1, b: [2] })
    const deep = (depth: number, leaf: unknown): unknown =>
      depth === 0 ? leaf : { next: deep(depth - 1, leaf) }
    const cases: [unknown, unknown][] = [
      [sparse, [1, null, 3]],
      [sparse, [1, Number.NaN, 3]],
      [sparse, [1, 2, 3]],
      [[Number.NEGATIVE_INFINITY], [null]],
      [{ a: Number.NEGATIVE_INFINITY }, { a: null }],
      [[Symbol('s')], [null]],
      [{ a: Symbol('s'), b: 1 }, { b: 1 }],
      [nullProto, { a: 1, b: [2] }],
      [nullProto, { b: [2], a: 1 }],
      [deep(80, 'leaf'), deep(80, 'leaf')],
      [deep(80, 'leaf'), deep(80, 'other')],
      [deep(80, Object.assign([1], { toJSON: () => 'x' })), deep(80, [1])]
    ]
    for (const [a, b] of cases) {
      expect(savedEntryJsonEqual(a, b), JSON.stringify([a, b])).toBe(sameJson(a, b))
    }
  })
})

type Session = Record<string, unknown>

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function randomEntry(rand: Rand): unknown {
  return {
    id: pick(rand, ['t1', 't2', 't3']),
    buffers: { leaf: 'x'.repeat(Math.floor(rand() * 60)) },
    extra: randomValue(rand, 2)
  }
}

function initialSession(rand: Rand): Session {
  const session: Session = { activeTabId: 'k0', recent: ['a', 'b'] }
  for (let f = 0; f < 4; f++) {
    const field: Record<string, unknown> = {}
    for (let e = 0; e < 6; e++) {
      field[`k${e}`] = randomEntry(rand)
    }
    session[`field${f}`] = field
  }
  return session
}

// Next published session: containers on edited paths are replaced, everything else is shared.
function nextSession(rand: Rand, session: Session): Session {
  const next: Session = { ...session }
  for (let edits = 1 + Math.floor(rand() * 3); edits > 0; edits--) {
    const fieldName = `field${Math.floor(rand() * 4)}`
    const current = next[fieldName]
    const field: Record<string, unknown> = isRecord(current) ? { ...current } : {}
    const keys = Object.keys(field)
    const key = keys.length > 0 ? pick(rand, keys) : 'k0'
    const roll = rand()
    if (roll < 0.25) {
      // IPC resend: every entry of the field arrives as a fresh equal copy.
      next[fieldName] = Object.fromEntries(
        Object.entries(field).map(([k, entry]) => [k, cloneValue(entry)])
      )
      continue
    }
    if (roll < 0.45) {
      field[key] = cloneValue(field[key])
    } else if (roll < 0.65) {
      field[key] = perturb(rand, field[key])
    } else if (roll < 0.75) {
      field[`k${Math.floor(rand() * 12)}`] = randomEntry(rand)
    } else if (roll < 0.85) {
      delete field[key]
    } else if (roll < 0.92) {
      next[fieldName] = Object.fromEntries(Object.entries(field).toReversed())
      continue
    } else {
      next.activeTabId = pick(rand, ['k0', 'k1', 'k2'])
      next.recent = rand() < 0.5 ? cloneValue(next.recent) : ['c']
    }
    next[fieldName] = field
  }
  return next
}

// Full recompute: every leaf whose JSON differs from the stored copy, by path.
function changedLeafPaths(stored: Session, next: Session): string[] {
  const changed: string[] = []
  for (const [field, value] of Object.entries(next)) {
    const before = stored[field]
    if (isRecord(value) && isRecord(before)) {
      for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') {
          continue
        }
        if (!Object.hasOwn(before, key) || JSON.stringify(entry) !== JSON.stringify(before[key])) {
          changed.push(JSON.stringify([field, key]))
        }
      }
    } else if (JSON.stringify(value) !== JSON.stringify(before)) {
      changed.push(JSON.stringify([field]))
    }
  }
  return changed.sort()
}

function assertHashesMatchFullRecompute(node: SavedNode): number {
  if (node.children) {
    return node.children.reduce((sum, child) => sum + assertHashesMatchFullRecompute(child), 0)
  }
  if (node.entryHash === undefined) {
    return 0
  }
  expect(node.entryHash).toBe(structuralEntryHash(node.value))
  return 1
}

describe('WorkspaceSessionSaveBaseline incremental diff', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'writes exactly the entries whose JSON changed and keeps every hash equal to a full recompute',
    () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const rand = rng(seed)
        const baseline = new WorkspaceSessionSaveBaseline({
          verifyMode: 'heal',
          auditEveryNSaves: 1_000
        })
        let session = initialSession(rand)
        const disk: Session = JSON.parse(JSON.stringify(session))
        baseline.acknowledge([baseline.capture(DOMAIN, session, 'whole').candidate])
        const seeding = baseline.createEntryHashSeeder()!
        baseline.markEntryHashesSeeded(
          seeding.seeder.runSlice(Infinity).seededDomains,
          seeding.epoch
        )
        let hashedLeaves = 0
        for (let step = 0; step < 200; step++) {
          const next = nextSession(rand, session)
          const { patch, candidate } = baseline.capture(DOMAIN, next, 'patch')
          expect(patch).toBeDefined()
          const setPaths = patch!.operations
            .filter((operation) => operation.kind === 'set')
            .map((operation) => JSON.stringify(operation.path))
            .sort()
          const expected = changedLeafPaths(disk, next)
          expect(setPaths).toEqual(expected)
          applyProfileStateDomainPatch(disk, prepareProfileStateDomainPatches([patch])[0]!)
          expect(JSON.stringify(disk)).toBe(JSON.stringify(next))
          baseline.acknowledge([candidate])
          hashedLeaves += assertHashesMatchFullRecompute(candidate.node!)
          if (step % 25 === 0) {
            expect(baseline.auditAcknowledged()).toEqual([])
          }
          session = next
        }
        expect(hashedLeaves).toBeGreaterThan(0)
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'still flags an in-place edit of the stored entry when an equal fresh copy replaces it',
    () => {
      const baseline = new WorkspaceSessionSaveBaseline({ verifyMode: 'heal' })
      const entry = { title: 'before' }
      const session = { tabs: { t1: entry } }
      baseline.acknowledge([baseline.capture(DOMAIN, session, 'whole').candidate])
      const seeding = baseline.createEntryHashSeeder()!
      baseline.markEntryHashesSeeded(seeding.seeder.runSlice(Infinity).seededDomains, seeding.epoch)

      entry.title = 'edited in place'
      const next = { tabs: { t1: { title: 'edited in place' } } }
      const { patch, candidate } = baseline.capture(DOMAIN, next, 'patch')
      expect(patch?.operations).toEqual([])
      baseline.acknowledge([candidate])

      expect(baseline.auditAcknowledged()).toEqual([DOMAIN])
      expect(baseline.hasAcknowledged(DOMAIN)).toBe(false)
    }
  )
})
