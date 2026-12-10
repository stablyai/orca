import { expect, it } from 'vitest'
import { botItemAskSheetAfterGesture, botItemAskSheetOpenHeight } from './bot-item-ask-sheet'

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
