import { expect, it } from 'vitest'
import { placeMobileDiffRange } from './mobile-diff-line-placement'
import { buildMobileDiffLines } from './mobile-diff-lines'

const total = [
  'export function total(items) {',
  '  if (!items) {',
  '    return 0',
  '  }',
  '  return items.length * tax',
  '}'
]
const reset = ['export function reset(cart) {', '  cart.items = []', '}']
const parse = [
  'export function parse(text) {',
  '  if (!text) {',
  '    return 0',
  '  }',
  '  return Number(text)',
  '}'
]
const licence = ['// Copyright', '// MIT']

const diffOf = (...blocks: string[][]) =>
  buildMobileDiffLines(
    `${[...reset, ''].join('\n')}\n`,
    `${blocks.flatMap((block) => [...block, '']).join('\n')}\n`
  ).lines

it('follows picked lines through a reload and never lands on other code', () => {
  const pickedIn = diffOf(total, reset)
  const place = (startLine: number, line: number, ...blocks: string[][]) => {
    const placed = placeMobileDiffRange({ startLine, line }, pickedIn, diffOf(...blocks))
    return placed && [placed.startLine, placed.line]
  }
  const edited = total.with(4, '  return items.length * (1 + tax)')
  const shortened = total.toSpliced(4, 1)

  expect(place(5, 5, total, reset)).toEqual([5, 5])
  expect(place(5, 5, licence, total, reset)).toEqual([8, 8])
  expect(place(2, 4, licence, total, reset)).toEqual([5, 7])
  expect(place(5, 5, reset, total)).toEqual([9, 9])
  // The closing brace of `total`, which `reset` and `parse` also have.
  expect(place(6, 6, licence, total, reset)).toEqual([9, 9])

  expect(place(5, 5, licence, edited, reset)).toBeNull()
  expect(place(5, 5, shortened, reset)).toBeNull()
  expect(place(4, 6, licence, edited, reset)).toBeNull()
  // `parse` puts the same brace on the same line, and the same `return 0`.
  expect(place(6, 6, parse, reset)).toBeNull()
  expect(place(3, 3, parse, reset)).toBeNull()
  expect(place(6, 6, edited, parse, reset)).toBeNull()
  // The picked line was rewritten, and `parse` now has its old text between the same lines.
  expect(place(5, 5, parse.with(4, total[4]), edited, reset)).toBeNull()

  // The same rewrite, with only repeated lines after the old text up to the file's end.
  const last = ['function a() {', '  const amount = calculate()', '  return 0', '}']
  const added = last.with(0, 'function b() {')
  const rewritten = last.with(1, '  const amount = calculate(1)')
  const placeLast = (line: number, ...blocks: string[][]) =>
    placeMobileDiffRange({ startLine: line, line }, diffOf(last), diffOf(...blocks))
  expect(placeLast(2, rewritten, added)).toBeNull()
  expect(placeLast(3, rewritten, added)).toBeNull()
  expect(placeLast(2, licence, last)).toEqual({ startLine: 5, line: 5 })
})
