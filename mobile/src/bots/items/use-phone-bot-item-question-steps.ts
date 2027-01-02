// The desktop's question steps on the phone (src/shared/bots/items/use-bot-item-question-steps): an ask's
// held answers are kept on the phone until they post, as the comment box's drafts are.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type { BotItemStatus } from '#shared/bots/items/bot-items'
import {
  botItemReplyTargetKey,
  sessionBotItemReplyTargets
} from '#shared/bots/items/bot-item-reply-target'
import {
  botItemHeldAnswersScope,
  createBotItemQuestionStepsHooks
} from '#shared/bots/items/use-bot-item-question-steps'
import {
  readDurableDraftFields,
  releaseDurableDraftFieldSlot,
  updateDurableDraftField,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { pairedHostIdOfBotsKey } from '../core/host-bots-read'
import {
  botItemListRetirer,
  bumpBotItemDraftClock,
  isBotItemAskCardOnPage,
  type ListedBotItem
} from './bot-item-ask-card-drafts'

// The item is named first, by the key of its host.
const SCOPE_PREFIX = botItemHeldAnswersScope('', '').slice(0, -1)
const heldRow = (scopeKey: string): string =>
  durableDraftRowKey(
    pairedHostIdOfBotsKey(scopeKey.slice(SCOPE_PREFIX.length)) ?? '',
    'itemAnswers',
    '',
    scopeKey
  )

type OffPageHeldRow = { itemKey: string; uid: string; askId: string; at: number }

const offPageHeldRows = new Map<string, Map<string, OffPageHeldRow>>()

function dropOffPageHeldRow(bot: string, row: string): void {
  const rows = offPageHeldRows.get(bot)
  if (rows?.delete(row) && rows.size === 0) {
    offPageHeldRows.delete(bot)
  }
}

/** An ask's held answers on the item `itemScope` names, as stored. */
export function readPhoneBotItemHeldAnswers(itemScope: string, askId: string): string {
  return readDurableDraftFields(heldRow(botItemHeldAnswersScope(itemScope, askId))).held ?? ''
}

function useHeldDraft(scopeKey: string): { draft: string; setDraft: (next: string) => void } {
  // A scope with no ask holds nothing.
  const row = scopeKey.endsWith(':') ? null : heldRow(scopeKey)
  const [draft, setDraft] = useDurableDraftField(row, 'held')
  useEffect(() => {
    if (!row) {
      return
    }
    const colon = scopeKey.lastIndexOf(':')
    const itemKey =
      scopeKey.startsWith(SCOPE_PREFIX) && colon > SCOPE_PREFIX.length
        ? scopeKey.slice(SCOPE_PREFIX.length, colon)
        : ''
    const askId = itemKey ? scopeKey.slice(colon + 1) : ''
    const nul = itemKey.lastIndexOf('\0')
    const bot = nul > 0 && nul < itemKey.length - 1 ? itemKey.slice(0, nul) : ''
    if (bot) {
      dropOffPageHeldRow(bot, row)
    }
    return () => {
      releaseDurableDraftFieldSlot(row)
      if (!bot) {
        return
      }
      if (askId && readDurableDraftFields(row).held) {
        const rows = offPageHeldRows.get(bot) ?? new Map<string, OffPageHeldRow>()
        rows.set(row, {
          itemKey,
          uid: itemKey.slice(nul + 1),
          askId,
          at: bumpBotItemDraftClock()
        })
        offPageHeldRows.set(bot, rows)
      } else {
        dropOffPageHeldRow(bot, row)
      }
    }
  }, [row, scopeKey])
  return { draft, setDraft }
}

/** Retires loaded off-page legacy `itemAnswers` rows only when the item is closed or gone. */
export function retireClosedPhoneBotItemHeldAnswers(
  hostKey: string,
  botId: string,
  items: readonly ListedBotItem[],
  askedAt: number,
  counts?: Partial<Record<BotItemStatus, number>>
): void {
  const bot = `${hostKey}\0${botId}`
  const rows = offPageHeldRows.get(bot)
  if (!rows) {
    return
  }
  const retire = botItemListRetirer(items, counts)
  for (const [row, entry] of rows) {
    if (entry.at > askedAt || isBotItemAskCardOnPage(entry.itemKey)) {
      continue
    }
    if (retire(entry.uid, entry.askId) === 'closed') {
      updateDurableDraftField(row, 'held', '')
      releaseDurableDraftFieldSlot(row)
      dropOffPageHeldRow(bot, row)
      sessionBotItemReplyTargets.write(botItemReplyTargetKey(entry.itemKey), '')
    }
  }
}

export const { useBotItemHeldAnswers, useBotItemQuestionSteps } = createBotItemQuestionStepsHooks(
  { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore },
  useHeldDraft
)
