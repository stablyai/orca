import { expect, it } from 'vitest'
import { cellsForInput } from './google-sheets'

it('keeps signed numeric literals numeric instead of quoting them as text', () => {
  const values = [['-1e3', '+.5', '-2.E-4', '1.', '1.5', '123', '-0']]
  expect(cellsForInput(values, false)).toEqual(values)
})

it('keeps expressions and formula-like text quoted unless formulas are wanted', () => {
  const values = [['=1+1', '+SUM(A1:A2)', '-1+2', '@SUM(A1:A2)', '-1e3+4']]
  expect(cellsForInput(values, false)).toEqual([
    ["'=1+1", "'+SUM(A1:A2)", "'-1+2", "'@SUM(A1:A2)", "'-1e3+4"]
  ])
})

it('leaves a leading-dot-only or sign-only cell alone when it is not a number', () => {
  // A lone "." or "+" starts a formula-ish entry but is not a numeric literal.
  expect(cellsForInput([['.', '+']], false)).toEqual([['.', "'+"]])
})

it('passes formula-like strings through when formulas are requested', () => {
  expect(cellsForInput([['=1+1']], true)).toEqual([['=1+1']])
})
