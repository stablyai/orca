import { expect, it } from 'vitest'
import { mayRunFromTextField } from './quibo-text-field-shortcut'

type Row = [
  chord: string,
  key: string,
  code: string,
  extra?: { altGraph?: true; isComposing?: true }
]

const input = ([chord, key, code, extra]: Row) => ({
  key,
  code,
  metaKey: chord.includes('Cmd'),
  ctrlKey: chord.includes('Ctrl'),
  altKey: chord.includes('Alt'),
  shiftKey: chord.includes('Shift'),
  ...extra
})
const runs = (platform: NodeJS.Platform, rows: Row[], richText = false) =>
  rows
    .filter((row) => mayRunFromTextField(input(row), platform, richText))
    .map(([chord, key]) => `${chord}+${key}`)

// Windows and Linux are not run by hand, and a mistake here eats what a person types.
it('leaves typing and editing keys with the field on every platform', () => {
  expect(
    runs('darwin', [
      ['', 'a', 'KeyA'],
      ['Shift', 'A', 'KeyA'],
      ['Alt', 'å', 'KeyA'],
      ['Alt', 'ArrowLeft', 'ArrowLeft'],
      ['Cmd', 'c', 'KeyC'],
      ['Cmd', 'v', 'KeyV'],
      ['Cmd Alt Shift', '◊', 'KeyV'],
      ['Cmd', 'x', 'KeyX'],
      ['Cmd', 'a', 'KeyA'],
      ['Cmd Shift', 'z', 'KeyZ'],
      ['Cmd', 'ArrowLeft', 'ArrowLeft'],
      ['Cmd', 'Backspace', 'Backspace'],
      ['Ctrl', 'k', 'KeyK'],
      ['Cmd', 'j', 'KeyJ', { isComposing: true }]
    ])
  ).toEqual([])
  for (const platform of ['win32', 'linux'] as const) {
    expect(
      runs(platform, [
        ['', 'a', 'KeyA'],
        ['Alt', 'a', 'KeyA'],
        ['Cmd', 'j', 'KeyJ'],
        ['Ctrl', 'c', 'KeyC'],
        ['Ctrl', 'v', 'KeyV'],
        ['Ctrl', 'x', 'KeyX'],
        ['Ctrl', 'a', 'KeyA'],
        ['Ctrl', 'z', 'KeyZ'],
        ['Ctrl', 'y', 'KeyY'],
        ['Ctrl', 'ArrowRight', 'ArrowRight'],
        ['Ctrl', 'Backspace', 'Backspace'],
        ['Ctrl', 'Insert', 'Insert'],
        ['Ctrl Alt', '€', 'KeyE'],
        ['Ctrl Alt', '2', 'Digit2', { altGraph: true }],
        ['Ctrl', 'j', 'KeyJ', { isComposing: true }]
      ])
    ).toEqual([])
  }
})

it('lets other Cmd and Ctrl chords through, except formatting in rich text', () => {
  const mac: Row[] = [
    ['Cmd Shift', 'j', 'KeyJ'],
    ['Cmd Alt', '∆', 'KeyJ'],
    ['Cmd', 'b', 'KeyB']
  ]
  expect(runs('darwin', mac)).toEqual(['Cmd Shift+j', 'Cmd Alt+∆', 'Cmd+b'])
  expect(runs('darwin', mac, true)).toEqual(['Cmd Shift+j', 'Cmd Alt+∆'])
  const other: Row[] = [
    ['Ctrl Shift', 'J', 'KeyJ'],
    ['Ctrl Alt', 'j', 'KeyJ'],
    ['Ctrl', 'b', 'KeyB']
  ]
  expect(runs('win32', other)).toEqual(['Ctrl Shift+J', 'Ctrl Alt+j', 'Ctrl+b'])
  expect(runs('linux', other, true)).toEqual(['Ctrl Shift+J', 'Ctrl Alt+j'])
})
