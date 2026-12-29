import { describe, expect, it, vi } from 'vitest'
import {
  NO_APP_PAGE,
  decodeAppPageRecord,
  mustDrawFirst,
  recordAsked,
  recordDrawn,
  recordForLaunch,
  recordInstalled,
  recordNotAsked,
  slotToWrite,
  withoutBuild,
  withoutSlot
} from './app-page-record'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

const build = (digit: string): string => digit.repeat(64)

const drawnPage = (digit: string) =>
  recordDrawn(recordAsked(recordInstalled(NO_APP_PAGE, { slot: 'a', buildId: build(digit) })))

describe('app page record', () => {
  it('goes back to the last page that drew after two launches that did not', () => {
    const first = drawnPage('1')
    const updated = recordInstalled(first, { slot: slotToWrite(first, 'a'), buildId: build('2') })
    expect(updated).toMatchObject({ slot: 'b', previous: { slot: 'a', buildId: build('1') } })

    const once = recordAsked(recordForLaunch(updated))
    const twice = recordAsked(recordForLaunch(once))
    expect([once.buildId, twice.buildId]).toEqual([build('2'), build('2')])

    const third = recordForLaunch(twice)
    expect(third).toMatchObject({ slot: 'a', buildId: build('1'), refused: [build('2')] })
  })

  it('never writes over the page on screen, and keeps it as the way back, when updates pile up', () => {
    const shown = drawnPage('1')
    const waiting = recordInstalled(shown, { slot: slotToWrite(shown, 'a'), buildId: build('2') })
    const newer = recordInstalled(waiting, {
      slot: slotToWrite(waiting, 'a'),
      buildId: build('3')
    })
    expect(newer).toMatchObject({
      slot: 'b',
      buildId: build('3'),
      previous: { slot: 'a', buildId: build('1') }
    })
  })

  it('never goes back to a page that failed while a newer one waited, nor writes over the only way back', () => {
    const shown = drawnPage('1')
    const waiting = recordInstalled(shown, { slot: 'b', buildId: build('2') })
    expect(mustDrawFirst(recordAsked(waiting), 'b')).toBe(true)
    // On screen under a reopened chat, so never asked.
    expect(mustDrawFirst(waiting, 'b')).toBe(true)
    expect(mustDrawFirst(waiting, 'a')).toBe(false)
    expect(mustDrawFirst(recordDrawn(recordAsked(waiting)), 'b')).toBe(false)

    const failed = withoutBuild(waiting, build('1'))
    expect(withoutBuild(failed, build('2'))).toMatchObject({ slot: null, buildId: null })
  })

  it('goes back to a page that first drew once a newer one was already in place', () => {
    const asked = recordAsked(recordInstalled(NO_APP_PAGE, { slot: 'a', buildId: build('1') }))
    const newer = recordInstalled(asked, { slot: 'b', buildId: build('2') })
    const drawn = recordDrawn(newer, { slot: 'a', buildId: build('1') })
    expect(withoutBuild(drawn, build('2'))).toMatchObject({ slot: 'a', buildId: build('1') })
  })

  it('keeps the only page that drew when updates pile up behind the app itself', () => {
    const waiting = recordInstalled(drawnPage('1'), { slot: 'b', buildId: build('2') })
    const slot = slotToWrite(waiting, null)
    expect(slot).toBe('b')
    const newer = recordInstalled(waiting, { slot, buildId: build('3') })
    expect(withoutBuild(newer, build('3'))).toMatchObject({ slot: 'a', buildId: build('1') })
  })

  it('falls back to the app itself when no page before it ever drew', () => {
    const only = recordInstalled(NO_APP_PAGE, { slot: 'a', buildId: build('1') })
    expect(withoutBuild(only, build('1'))).toMatchObject({ slot: null, buildId: null })
  })

  it('does not blame a page for launches that opened another screen', () => {
    let record = drawnPage('1')
    for (let launch = 0; launch < 5; launch += 1) {
      record = recordNotAsked(recordAsked(recordForLaunch(record)))
    }
    expect(record).toMatchObject({ slot: 'a', buildId: build('1'), undrawn: 0, refused: [] })
  })

  it('uses the page before one whose slot was left half updated, without blaming either', () => {
    const first = drawnPage('1')
    const waiting = recordInstalled(first, { slot: 'b', buildId: build('2') })
    expect(withoutSlot(waiting)).toEqual({
      slot: 'a',
      buildId: build('1'),
      undrawn: 0,
      drawn: true,
      previous: null,
      refused: []
    })
  })

  it('reads a damaged record as none', () => {
    expect(decodeAppPageRecord('{"slot":"a","buildId":"nope"}')).toEqual(NO_APP_PAGE)
    expect(decodeAppPageRecord('{')).toEqual(NO_APP_PAGE)
  })
})
