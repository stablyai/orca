// The desktop's question steps on the phone (src/shared/bots/items/use-bot-item-question-steps): an ask's
// held answers are kept on the phone until they post, as the comment box's drafts are.
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  botItemHeldAnswersScope,
  createBotItemQuestionStepsHooks
} from '#shared/bots/items/use-bot-item-question-steps'
import { readDurableDraftFields, useDurableDraftField } from '../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../drafts/durable-draft-rows'

const heldRow = (scopeKey: string): string => durableDraftRowKey('itemAnswers', '', scopeKey)

/** An ask's held answers on the item `itemScope` names, as stored. */
export function readPhoneBotItemHeldAnswers(itemScope: string, askId: string): string {
  return readDurableDraftFields(heldRow(botItemHeldAnswersScope(itemScope, askId))).held ?? ''
}

function useHeldDraft(scopeKey: string): { draft: string; setDraft: (next: string) => void } {
  // A scope with no ask holds nothing.
  const row = scopeKey.endsWith(':') ? null : heldRow(scopeKey)
  const [draft, setDraft] = useDurableDraftField(row, 'held')
  return { draft, setDraft }
}

export const { useBotItemHeldAnswers, useBotItemQuestionSteps } = createBotItemQuestionStepsHooks(
  { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore },
  useHeldDraft
)
