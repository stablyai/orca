import { expect, it } from 'vitest'
import {
  botItemAskCommentWhole,
  botItemAskSheetAfterGesture,
  botItemAskSheetOpenHeight
} from './bot-item-ask-sheet'

const heights = ['low', 'mid', 'high'] as const
const screen = { windowHeight: 678 }
const tap = { ...screen, dy: 3, endY: 300 }
const up = { ...screen, dy: -40, endY: 260 }
const down = { ...screen, dy: 40, endY: 340 }
const toBottom = { ...screen, dy: 400, endY: 670 }

it('opens mid on a portrait screen and low on a landscape one', () => {
  expect(botItemAskSheetOpenHeight({ width: 466, height: 678 })).toBe('mid')
  expect(botItemAskSheetOpenHeight({ width: 678, height: 466 })).toBe('low')
})

it('steps one height per tap or drag, and folds down from low or at the bottom edge', () => {
  expect(heights.map((h) => botItemAskSheetAfterGesture(h, tap))).toEqual(['mid', 'high', 'low'])
  expect(heights.map((h) => botItemAskSheetAfterGesture(h, up))).toEqual(['mid', 'high', 'high'])
  expect(heights.map((h) => botItemAskSheetAfterGesture(h, down))).toEqual(['fold', 'low', 'mid'])
  expect(botItemAskSheetAfterGesture('high', toBottom)).toBe('fold')
})

it('counts the asking comment shown while all its words are inside the activity view', () => {
  const view = { top: 100, height: 300 }
  const words = { top: 44, bottom: 12 }
  expect(botItemAskCommentWhole({ top: 250, height: 150 }, view, words)).toBe(true)
  // Its byline cut off above, its words all below the view's top.
  expect(botItemAskCommentWhole({ top: 60, height: 150 }, view, words)).toBe(true)
  expect(botItemAskCommentWhole({ top: 50, height: 150 }, view, words)).toBe(false)
  expect(botItemAskCommentWhole({ top: 280, height: 150 }, view, words)).toBe(false)
})
