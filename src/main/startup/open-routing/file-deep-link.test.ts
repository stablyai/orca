import { expect, it } from 'vitest'
import { DeepLinkState } from '../deep-link-state'
import { parseFileDeepLink } from './file-deep-link'

it.each([
  ['orca://file/repo/src/a.ts:12', { path: '/repo/src/a.ts', position: { line: 12 } }],
  ['orca://file/repo/a.ts:12:4', { path: '/repo/a.ts', position: { line: 12, column: 4 } }],
  ['orca://file/repo/a.ts', { path: '/repo/a.ts' }],
  [
    'orca://file/my%20repo/%D1%84%D0%B0%D0%B9%D0%BB%23%3F%25.ts:3',
    { path: '/my repo/файл#?%.ts', position: { line: 3 } }
  ],
  ['orca://file/repo/a%3A12:3', { path: '/repo/a:12', position: { line: 3 } }],
  ['orca://file/C:/repo/a%20b.ts:5', { path: 'C:/repo/a b.ts', position: { line: 5 } }],
  ['orca://file/C:%5Crepo%5Ca.ts:5', { path: 'C:\\repo\\a.ts', position: { line: 5 } }],
  ['orca://file//server/share/a.ts:5', { path: '//server/share/a.ts', position: { line: 5 } }]
])('reads %s', (link, expected) => {
  expect(parseFileDeepLink(link)).toEqual(expected)
})

it.each([
  'orca://file/',
  'orca://file/repo/a.ts:0',
  'orca://file/repo/a.ts:99999999999999999999',
  'orca://file/repo/a#b.ts:3',
  'orca://file/repo/a.ts?line=3',
  'orca://file/repo/a.ts?',
  'orca://file/repo/a.ts#',
  'orca://files/repo/a.ts:3',
  'file:///repo/a.ts:3'
])('refuses %s', (link) => {
  expect(parseFileDeepLink(link)).toBeNull()
})

it('hands a pending file link to another instance unchanged', () => {
  const state = new DeepLinkState()
  const link = 'orca://file/repo/a%23b.ts:3'
  state.capture(['orca', link])
  expect(state.drainArguments()).toEqual([link])
  expect(state.consumeFileLink()).toBeNull()
})
