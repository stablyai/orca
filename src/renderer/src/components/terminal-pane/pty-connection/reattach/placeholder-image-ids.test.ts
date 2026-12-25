import { expect, it } from 'vitest'
import { readPlaceholderImageIds } from './placeholder-image-ids'

const CELL = '\u{10EEEE}\u0305\u0305'
const idsIn = (ansi: string): number[] => [...readPlaceholderImageIds(ansi)]

it('reads the image id each placeholder run takes from its foreground colour', () => {
  expect(idsIn(`\x1b[38;2;1;2;3m${CELL}${CELL}\r\n${CELL}`)).toEqual([0x010203])
  expect(idsIn(`\x1b[1;38;5;200;48;2;9;9;9m${CELL}\x1b[31m${CELL}\x1b[97m${CELL}`)).toEqual([
    200, 1, 15
  ])
  expect(idsIn(`\x1b[38:2::0:255:0m${CELL}\x1b[38:5:42m${CELL}`)).toEqual([65280, 42])
  // Background, underline colour, cursor moves and other attributes leave the foreground alone.
  expect(
    idsIn(`\x1b[38;5;7m\x1b[4:3;58:2::1:1:1m\x1b[48;5;38m\x1b[58;5;30m\x1b[4:0m\x1b[31C${CELL}`)
  ).toEqual([7])
  // The default colour names no image, and colours without placeholder cells name none either.
  expect(idsIn(`\x1b[38;5;7m\x1b[m${CELL}\x1b[38;5;8m\x1b[39m${CELL}\x1b[38;5;9mtext`)).toEqual([])
})
