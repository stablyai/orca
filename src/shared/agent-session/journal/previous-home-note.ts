import type { CopyTranslate } from '../../i18n/english-translate'
import { isPlainRecord } from '../../validation/plain-record'
import type { AgentJournalStatusItemFields } from './agent-journal-status-item-fields'
import { isOrcaSessionId } from '../identity/orca-session-address'
import { parseAgentJournalItemKey } from './agent-session-journal-item-key'

export const PREVIOUS_HOME_PRESENTATION = 'previous-home'
export const PREVIOUS_HOME_PREFIX = 'previous-home:'
export const PREVIOUS_HOME_LABEL = 'Previous Home Chat'

/** Only a host-authored journal identity can supply the history target. */
export function previousHomeSessionId(itemId?: string): string | null {
  const identity = itemId && parseAgentJournalItemKey(itemId)
  if (
    !identity ||
    identity.provider !== 'orca' ||
    !identity.clientMessageId.startsWith(PREVIOUS_HOME_PREFIX)
  ) {
    return null
  }
  const id = identity.clientMessageId.slice(PREVIOUS_HOME_PREFIX.length)
  return isOrcaSessionId(id) ? id : null
}

export const HOME_ROTATION_FRAME_KIND = 'notice:home-rotation'

export type HomeRotationReceipt = {
  sequence: number
  contextPercent?: number
  openItems?: number
  resumedItems?: number
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function readHomeRotationReceipt(
  frame: AgentJournalStatusItemFields['providerFrame']
): HomeRotationReceipt | undefined {
  if (
    frame?.provider !== 'orca' ||
    frame.kind !== HOME_ROTATION_FRAME_KIND ||
    frame.payload.truncated
  ) {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(frame.payload.head)
    if (!isPlainRecord(value) || !isCount(value.sequence) || !value.sequence) {
      return undefined
    }
    return {
      sequence: value.sequence,
      ...(isCount(value.contextPercent) ? { contextPercent: value.contextPercent } : {}),
      ...(isCount(value.openItems) ? { openItems: value.openItems } : {}),
      ...(isCount(value.resumedItems) && value.resumedItems > 0
        ? { resumedItems: value.resumedItems }
        : {})
    }
  } catch {
    return undefined
  }
}

export function homeRotationReceiptLabels(
  receipt: HomeRotationReceipt,
  t: CopyTranslate
): string[] {
  const { sequence, contextPercent, openItems, resumedItems } = receipt
  const labels = [t('bots.homeRotation.receipt', 'Home rotation #{{number}}', { number: sequence })]
  if (contextPercent !== undefined) {
    labels.push(
      t('bots.homeRotation.contextUsed', '{{percent}}% context used', { percent: contextPercent })
    )
  }
  if (openItems !== undefined) {
    labels.push(
      t('bots.homeRotation.openItems', '{{count}} open tasks', {
        count: openItems,
        defaultValue_one: '{{count}} open task'
      })
    )
  }
  if (resumedItems !== undefined && resumedItems > 0) {
    labels.push(
      t('bots.homeRotation.resumedItems', 'Picked up {{count}} tasks', {
        count: resumedItems,
        defaultValue_one: 'Picked up {{count}} task'
      })
    )
  }
  return labels
}
