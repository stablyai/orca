import { describe, expect, it } from 'vitest'
import { findAxMatches, isCompleteAxTree, requireSingleAxMatch } from './emulator-ax-match'

const at = (x: number, y: number) => ({ x, y, width: 0.2, height: 0.1 })
const center = (x: number, y: number) => ({ x: x + 0.1, y: y + 0.05, enabled: true })

describe('findAxMatches', () => {
  it.each([
    ['iOS label', [{ label: 'Log in', frame: at(0, 0), children: [] }]],
    ['Android text', { children: [{ text: 'Log in', frame: at(0, 0), children: [] }] }],
    ['Android contentDesc', { children: [{ contentDesc: ' Log in ', frame: at(0, 0) }] }]
  ])('reads the %s', (_source, tree) => {
    expect(findAxMatches(tree, 'Log in')).toEqual([center(0, 0)])
  })

  it('takes the innermost of nested elements that share a label', () => {
    const tree = [
      {
        label: 'Settings',
        frame: { x: 0, y: 0, width: 1, height: 1 },
        children: [{ label: 'Settings', frame: at(0.5, 0.5) }]
      }
    ]
    expect(findAxMatches(tree, 'Settings')).toEqual([center(0.5, 0.5)])
  })

  it('falls back to the outer element when the inner one is not on screen', () => {
    const inner = { label: 'Go', frame: { x: 0, y: 0, width: 0, height: 0 } }
    const tree = [{ label: 'Go', frame: at(0, 0), children: [inner] }]
    expect(findAxMatches(tree, 'Go')).toEqual([center(0, 0)])
  })

  it('matches one line of a multi-line label only when no whole label matches', () => {
    const tab = { contentDesc: 'Home\nTab 1 of 3', frame: at(0, 0.8) }
    expect(findAxMatches([tab], 'Home')).toEqual([center(0, 0.8)])
    expect(findAxMatches([tab, { text: 'Home', frame: at(0, 0) }], 'Home')).toEqual([center(0, 0)])
    expect(findAxMatches([tab], 'Tab')).toEqual([])
  })

  it('leaves out elements that are off screen, empty, or have no frame', () => {
    const tree = [
      { label: 'Row', frame: at(0, 1.2) },
      { label: 'Row', frame: { x: 0, y: 0, width: 0, height: 0 } },
      { label: 'Row' }
    ]
    expect(findAxMatches(tree, 'Row')).toEqual([])
  })
})

it.each([
  ['a full tree', [{ label: 'Row', frame: at(0, 0) }], true],
  ['an empty tree', [], false],
  ['an empty Android tree', { children: [] }, false],
  ['a tree without positions', { children: [{ text: 'Row', children: [] }] }, false],
  ['an iOS root without a size', [{ frame: { x: 0, y: 0, width: 0, height: 0 } }], false],
  ['a cut-off tree', [{ frame: at(0, 0), children: [{ truncated: true }] }], false]
])('counts %s as proof that a label is gone', (_name, tree, complete) => {
  expect(isCompleteAxTree(tree)).toBe(complete)
})

describe('requireSingleAxMatch', () => {
  it.each([
    ['emulator_element_not_found', []],
    ['emulator_element_disabled', [{ label: 'Go', enabled: false, frame: at(0, 0) }]],
    [
      'emulator_element_ambiguous',
      [
        { label: 'Go', frame: at(0, 0) },
        { label: 'Go', frame: at(0, 0.5) }
      ]
    ]
  ])('refuses to tap with %s', (code, tree) => {
    expect(() => requireSingleAxMatch(tree, 'Go')).toThrow(expect.objectContaining({ code }))
  })
})
