import {
  isPlainContainer,
  sameKeys,
  serializableKeys,
  type SavedNode
} from './workspace-session-save-baseline-node'

/** Target main-thread slice budget for background seeding and idle audits (kept well under 20 ms). */
export const SAVE_BASELINE_SLICE_BUDGET_MS = 4
/** Small initial seed slice run after a whole-save commit so small profiles seed immediately. */
export const SAVE_BASELINE_INITIAL_SEED_BUDGET_MS = 2

const MAX_HASH_DEPTH = 32
const LEAVES_PER_CLOCK_CHECK = 8
const CHECKS_PER_CLOCK_CHECK = 256
const SKIPS_PER_CLOCK_CHECK = 512

const hashFloat64 = new Float64Array(1)
const hashUint32 = new Uint32Array(hashFloat64.buffer)

type HashLanes = {
  h1: number
  h2: number
}

function mixInt(lanes: HashLanes, value: number): void {
  lanes.h1 = Math.imul(lanes.h1 ^ value, 0x01000193)
  lanes.h2 = Math.imul(lanes.h2 ^ (value + 0x9e3779b9), 0x85ebca6b)
}

function mixString(lanes: HashLanes, str: string): void {
  mixInt(lanes, str.length)
  for (let i = 0; i < str.length; i++) {
    mixInt(lanes, str.charCodeAt(i))
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hashValue(lanes: HashLanes, value: unknown, depth: number, inArray: boolean): void {
  if (value === null) {
    mixInt(lanes, 1)
    return
  }
  if (typeof value === 'boolean') {
    mixInt(lanes, value ? 2 : 3)
    return
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) {
      mixInt(lanes, 4)
      hashFloat64[0] = value === 0 ? 0 : value
      mixInt(lanes, hashUint32[0]!)
      mixInt(lanes, hashUint32[1]!)
    } else {
      // JSON.stringify serializes NaN/Infinity as null.
      mixInt(lanes, 1)
    }
    return
  }
  if (typeof value === 'string') {
    mixInt(lanes, 5)
    mixString(lanes, value)
    return
  }
  const valueType = typeof value
  if (valueType === 'undefined' || valueType === 'function' || valueType === 'symbol') {
    mixInt(lanes, inArray ? 1 : 0)
    return
  }
  if (depth >= MAX_HASH_DEPTH) {
    mixInt(lanes, 11)
    return
  }
  if (Array.isArray(value)) {
    mixInt(lanes, 6)
    mixInt(lanes, value.length)
    for (let i = 0; i < value.length; i++) {
      hashValue(lanes, value[i], depth + 1, true)
    }
    mixInt(lanes, 7)
    return
  }
  if (isObjectRecord(value)) {
    if (typeof value.toJSON === 'function') {
      const converted = value.toJSON()
      if (converted !== value) {
        hashValue(lanes, converted, depth + 1, inArray)
        return
      }
    }
    mixInt(lanes, 8)
    for (const key in value) {
      if (!Object.hasOwn(value, key)) {
        continue
      }
      const prop = value[key]
      const propType = typeof prop
      // Match JSON.stringify: omit undefined, function, and symbol properties.
      if (prop === undefined || propType === 'function' || propType === 'symbol') {
        continue
      }
      mixString(lanes, key)
      hashValue(lanes, prop, depth + 1, false)
    }
    mixInt(lanes, 9)
    return
  }
  mixInt(lanes, 10)
}

/**
 * Allocation-free two-lane 53-bit structural hash matching JSON.stringify's observable semantics.
 * Used off the hot path by shipped idle audits to detect in-entry mutations (e.g. tabs.push or
 * tab.title = ...) that preserve outer container identity.
 */
export function structuralEntryHash(value: unknown): number {
  const lanes: HashLanes = { h1: 0x811c9dc5, h2: 0x27d4eb2d }
  hashValue(lanes, value, 0, false)
  // Finalize both lanes so small tail differences avalanche across all 53 output bits.
  lanes.h1 ^= lanes.h1 >>> 16
  lanes.h1 = Math.imul(lanes.h1, 0x85ebca6b)
  lanes.h1 ^= lanes.h1 >>> 13
  lanes.h2 ^= lanes.h2 >>> 15
  lanes.h2 = Math.imul(lanes.h2, 0xc2b2ae35)
  lanes.h2 ^= lanes.h2 >>> 16
  return (lanes.h1 >>> 0) * 0x200000 + (lanes.h2 & 0x1fffff)
}

export type BaselineDomainEntry = {
  domain: string
  node: SavedNode
}

type SeedCursorFrame = {
  children: readonly SavedNode[]
  index: number
}

/** Time-sliced entry-hash seeder over acknowledged baseline trees so large profiles stay off the hot path. */
export class SlicedBaselineEntryHashSeeder {
  private domainIndex = 0
  private readonly stack: SeedCursorFrame[] = []
  private currentDomain: string | null = null

  constructor(private readonly entries: readonly BaselineDomainEntry[]) {}

  runSlice(budgetMs: number): { done: boolean; seededDomains: string[] } {
    const deadline = Number.isFinite(budgetMs) ? performance.now() + budgetMs : Infinity
    const seededDomains: string[] = []
    let hashedSinceClock = 0
    let skippedSinceClock = 0

    while (this.domainIndex < this.entries.length || this.stack.length > 0) {
      if (this.stack.length === 0) {
        const entry = this.entries[this.domainIndex]!
        this.currentDomain = entry.domain
        if (entry.node.children) {
          this.stack.push({ children: entry.node.children, index: 0 })
        } else {
          if (entry.node.entryHash === undefined) {
            entry.node.entryHash = structuralEntryHash(entry.node.value)
            hashedSinceClock += 1
          }
          seededDomains.push(entry.domain)
          this.currentDomain = null
          this.domainIndex += 1
          continue
        }
      }

      const frame = this.stack.at(-1)!
      if (frame.index >= frame.children.length) {
        this.stack.pop()
        if (this.stack.length === 0 && this.currentDomain !== null) {
          seededDomains.push(this.currentDomain)
          this.currentDomain = null
          this.domainIndex += 1
          if (performance.now() >= deadline && this.domainIndex < this.entries.length) {
            return { done: false, seededDomains }
          }
        }
        continue
      }

      const child = frame.children[frame.index]!
      frame.index += 1
      if (child.children) {
        this.stack.push({ children: child.children, index: 0 })
      } else if (child.entryHash === undefined) {
        child.entryHash = structuralEntryHash(child.value)
        hashedSinceClock += 1
      } else {
        skippedSinceClock += 1
      }

      if (
        hashedSinceClock >= LEAVES_PER_CLOCK_CHECK ||
        skippedSinceClock >= SKIPS_PER_CLOCK_CHECK
      ) {
        hashedSinceClock = 0
        skippedSinceClock = 0
        if (performance.now() >= deadline) {
          return { done: false, seededDomains }
        }
      }
    }

    return { done: true, seededDomains }
  }
}

type AuditCursorFrame = {
  container: Record<string, unknown>
  keys: readonly string[]
  children: readonly SavedNode[]
  index: number
}

/** Time-sliced idle auditor checking container keys/identities and leaf structural content hashes. */
export class SlicedBaselineIdleAuditor {
  private domainIndex = 0
  private readonly stack: AuditCursorFrame[] = []
  private currentDomain: string | null = null
  private readonly mismatched: string[] = []

  constructor(private readonly entries: readonly BaselineDomainEntry[]) {}

  private failCurrentDomain(): void {
    if (this.currentDomain !== null) {
      this.mismatched.push(this.currentDomain)
      this.currentDomain = null
    }
    this.stack.length = 0
    this.domainIndex += 1
  }

  runSlice(budgetMs: number): { done: boolean; mismatchedDomains: string[] } {
    const deadline = Number.isFinite(budgetMs) ? performance.now() + budgetMs : Infinity
    let leavesSinceClock = 0
    let checksSinceClock = 0

    while (this.domainIndex < this.entries.length || this.stack.length > 0) {
      if (this.stack.length === 0) {
        const entry = this.entries[this.domainIndex]!
        this.currentDomain = entry.domain
        const { node } = entry
        if (!node.keys || !node.children || !isPlainContainer(node.value)) {
          this.failCurrentDomain()
          continue
        }
        if (!sameKeys(serializableKeys(node.value), node.keys)) {
          this.failCurrentDomain()
          continue
        }
        this.stack.push({
          container: node.value,
          keys: node.keys,
          children: node.children,
          index: 0
        })
        checksSinceClock += 1
      }

      const frame = this.stack.at(-1)!
      if (frame.index >= frame.keys.length) {
        this.stack.pop()
        if (this.stack.length === 0 && this.currentDomain !== null) {
          this.currentDomain = null
          this.domainIndex += 1
          if (performance.now() >= deadline && this.domainIndex < this.entries.length) {
            return { done: false, mismatchedDomains: [...this.mismatched] }
          }
        }
        continue
      }

      const key = frame.keys[frame.index]!
      const child = frame.children[frame.index]!
      frame.index += 1
      const childValue = frame.container[key]
      if (!Object.is(childValue, child.value)) {
        this.failCurrentDomain()
        continue
      }
      if (child.keys && child.children) {
        if (!isPlainContainer(childValue) || !sameKeys(serializableKeys(childValue), child.keys)) {
          this.failCurrentDomain()
          continue
        }
        this.stack.push({
          container: childValue,
          keys: child.keys,
          children: child.children,
          index: 0
        })
        checksSinceClock += 1
      } else if (child.entryHash !== undefined) {
        if (structuralEntryHash(childValue) !== child.entryHash) {
          this.failCurrentDomain()
          continue
        }
        leavesSinceClock += 1
      } else {
        child.entryHash = structuralEntryHash(childValue)
        leavesSinceClock += 1
      }

      if (
        leavesSinceClock >= LEAVES_PER_CLOCK_CHECK ||
        checksSinceClock >= CHECKS_PER_CLOCK_CHECK
      ) {
        leavesSinceClock = 0
        checksSinceClock = 0
        if (performance.now() >= deadline) {
          return { done: false, mismatchedDomains: [...this.mismatched] }
        }
      }
    }

    return { done: true, mismatchedDomains: [...this.mismatched] }
  }
}
