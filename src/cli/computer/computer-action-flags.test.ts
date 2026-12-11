import { describe, expect, it } from 'vitest'
import { getComputerActionObserveFlags, getComputerClickActionFlags } from './computer-action-flags'

describe('getComputerClickActionFlags', () => {
  it('rejects a valueless --modifiers instead of clicking without modifiers', () => {
    const flags = new Map<string, string | boolean>([
      ['x', '10'],
      ['y', '20'],
      ['modifiers', true]
    ])
    expect(() => getComputerClickActionFlags(flags)).toThrow(
      '--modifiers requires a value; it was passed with none.'
    )
  })

  it('rejects an empty --mouse-button instead of defaulting to a left click', () => {
    const flags = new Map<string, string | boolean>([
      ['x', '10'],
      ['y', '20'],
      ['mouse-button', '']
    ])
    expect(() => getComputerClickActionFlags(flags)).toThrow(
      'Unsupported --mouse-button; expected left, right, or middle'
    )
  })
})

function observe(
  entries: [string, string | boolean][]
): ReturnType<typeof getComputerActionObserveFlags> {
  return getComputerActionObserveFlags(new Map(entries))
}

describe('getComputerActionObserveFlags screenshots', () => {
  it('skips the screenshot unless --screenshot or a size flag asks for one', () => {
    expect(observe([]).noScreenshot).toBe(true)
    expect(observe([['screenshot', true]]).noScreenshot).toBeUndefined()
    expect(observe([['screenshot-scale', '1']])).toMatchObject({
      screenshotScale: 1,
      noScreenshot: undefined
    })
  })

  it('refuses --screenshot together with --no-screenshot', () => {
    expect(() =>
      observe([
        ['screenshot', true],
        ['no-screenshot', true]
      ])
    ).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
  })
})
