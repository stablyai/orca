import { expect, it } from 'vitest'
import { filterSshTargets } from './ssh-target-list-model'

function target(overrides: {
  id: string
  label: string
  host?: string
  port?: number
  username?: string
  configHost?: string
}) {
  return { host: 'example.com', port: 22, username: 'dev', ...overrides }
}

it('matches Turkish dotted-I names with plain lowercase queries', () => {
  const pek = target({ id: 'a', label: 'İPEK Sunucusu', host: 'İSTANBUL.example' })
  const other = target({ id: 'b', label: 'Build box' })
  expect(filterSshTargets([pek, other], 'ipek')).toEqual([pek])
  expect(filterSshTargets([pek, other], 'istanbul')).toEqual([pek])
  // A lowercase dotless ı is the same letter for search, as in the other Orca search boxes.
  expect(filterSshTargets([pek, other], 'ıstanbul')).toEqual([pek])
})

it('still matches configHost and username case-insensitively', () => {
  const box = target({ id: 'a', label: 'Prod', configHost: 'Prod-Alias', username: 'Deploy' })
  expect(filterSshTargets([box], 'prod-alias')).toEqual([box])
  expect(filterSshTargets([box], 'DEPLOY')).toEqual([box])
})

it('returns every target for a blank query and none for a miss', () => {
  const a = target({ id: 'a', label: 'A' })
  const b = target({ id: 'b', label: 'B' })
  expect(filterSshTargets([a, b], '   ')).toEqual([a, b])
  expect(filterSshTargets([a, b], 'zzz')).toEqual([])
})

it('keeps matching a decomposed accent the plain lowercase filter already found', () => {
  const cafe = target({ id: 'a', label: 'Cafe\u0301 server' })
  expect(filterSshTargets([cafe], 'cafe')).toEqual([cafe])
})
