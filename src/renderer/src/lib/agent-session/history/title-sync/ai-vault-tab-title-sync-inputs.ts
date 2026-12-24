import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AiVaultTitleRequestInputs } from './ai-vault-tab-title-request-inputs'
import {
  activeOwnerInputsChanged,
  nonActiveOwnerInputsChanged
} from '../../identity/pane-conversation-owner-diff'

export function relevantRecordEqual<T extends object>(
  current: Record<string, T>,
  previous: Record<string, T>,
  relevant: (entry: T) => boolean,
  equal: (current: T, previous: T) => boolean
): boolean {
  if (current === previous) {
    return true
  }
  const changes = readRecordChanges(current, previous)
  if (changes?.kind === 'addressed') {
    for (const key of changes.keys) {
      const left = current[key]
      const right = previous[key]
      if (left && relevant(left)) {
        if (!right || !relevant(right) || !equal(left, right)) {
          return false
        }
      } else if (right && relevant(right)) {
        return false
      }
    }
    return true
  }
  const before = Object.entries(previous).filter(([, entry]) => relevant(entry))
  let index = 0
  for (const [key, entry] of Object.entries(current)) {
    if (!relevant(entry)) {
      continue
    }
    const prior = before[index++]
    if (!prior || prior[0] !== key || !equal(entry, prior[1])) {
      return false
    }
  }
  return index === before.length
}

export function ownerInputsChanged(
  current: AiVaultTitleRequestInputs,
  previous: AiVaultTitleRequestInputs
): boolean {
  return (
    nonActiveOwnerInputsChanged(current, previous) || activeOwnerInputsChanged(current, previous)
  )
}
