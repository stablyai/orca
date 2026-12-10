// Fast equality helpers for WindowViewRecord narrowing.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function isEmptyRecord(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) {
    return false
  }
  for (const key in v) {
    if (Object.hasOwn(v, key)) {
      return false
    }
  }
  return true
}

export function sameOptionalRecord(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (sent === undefined) {
    return current === undefined || isEmptyRecord(current)
  }
  if (current === undefined) {
    return isEmptyRecord(sent)
  }
  return structuralValuesEqual(sent, current)
}

export function sameNumberRecord(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (sent === undefined) {
    return current === undefined || isEmptyRecord(current)
  }
  if (current === undefined) {
    return isEmptyRecord(sent)
  }
  if (!isPlainRecord(sent) || !isPlainRecord(current)) {
    return false
  }
  let sentCount = 0
  for (const k in sent) {
    if (!Object.hasOwn(sent, k)) {
      continue
    }
    sentCount += 1
    if (!Object.hasOwn(current, k) || sent[k] !== current[k]) {
      return false
    }
  }
  let currentCount = 0
  for (const k in current) {
    if (Object.hasOwn(current, k)) {
      currentCount += 1
    }
  }
  return sentCount === currentCount
}

function sameStringArray(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

export function sameOptionalGroupsRecord(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (sent === undefined) {
    return current === undefined || isEmptyRecord(current)
  }
  if (current === undefined) {
    return isEmptyRecord(sent)
  }
  if (!isPlainRecord(sent) || !isPlainRecord(current)) {
    return false
  }
  let aCount = 0
  for (const k in sent) {
    if (!Object.hasOwn(sent, k)) {
      continue
    }
    aCount += 1
    if (!Object.hasOwn(current, k)) {
      return false
    }
    const ga = sent[k]
    const gb = current[k]
    if (ga === gb) {
      continue
    }
    if (
      !isPlainRecord(ga) ||
      !isPlainRecord(gb) ||
      ga.activeTabId !== gb.activeTabId ||
      !sameStringArray(ga.recentTabIds, gb.recentTabIds)
    ) {
      return false
    }
  }
  let bCount = 0
  for (const k in current) {
    if (Object.hasOwn(current, k)) {
      bCount += 1
    }
  }
  return aCount === bCount
}

export function sameOptionalPaneView(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (!isPlainRecord(sent) || !isPlainRecord(current)) {
    return false
  }
  if (
    sent.activeLeafId !== current.activeLeafId ||
    sent.expandedLeafId !== current.expandedLeafId
  ) {
    return false
  }
  let aCount = 0
  for (const k in sent) {
    if (!Object.hasOwn(sent, k)) {
      continue
    }
    aCount += 1
    if (
      k !== 'activeLeafId' &&
      k !== 'expandedLeafId' &&
      !structuralValuesEqual(sent[k], current[k])
    ) {
      return false
    }
  }
  let bCount = 0
  for (const k in current) {
    if (Object.hasOwn(current, k)) {
      bCount += 1
    }
  }
  return aCount === bCount
}

export function sameOptionalFlatRecord(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (!isPlainRecord(sent) || !isPlainRecord(current)) {
    return false
  }
  let aCount = 0
  for (const k in sent) {
    if (!Object.hasOwn(sent, k)) {
      continue
    }
    aCount += 1
    if (!Object.hasOwn(current, k)) {
      return false
    }
    const va = sent[k]
    const vb = current[k]
    if (
      va !== vb &&
      (typeof va !== 'object' || typeof vb !== 'object' || !structuralValuesEqual(va, vb))
    ) {
      return false
    }
  }
  let bCount = 0
  for (const k in current) {
    if (Object.hasOwn(current, k)) {
      bCount += 1
    }
  }
  return aCount === bCount
}

export function sameOptionalValue(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (sent === undefined || current === undefined) {
    return false
  }
  return structuralValuesEqual(sent, current)
}
