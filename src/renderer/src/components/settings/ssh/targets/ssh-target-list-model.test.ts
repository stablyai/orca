import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { filterSshTargets } from './ssh-target-list-model'

const target = (id: string, overrides: Partial<SshTarget> = {}): SshTarget => ({
  id,
  label: id,
  host: `${id}.example.test`,
  port: 22,
  username: 'alice',
  ...overrides
})

const TARGETS: readonly SshTarget[] = [
  target('plain', { label: 'cafe-server', host: 'plain.example.test' }),
  target('nfc', { label: 'caf\u00e9-nfc', host: 'nfc.example.test' }),
  target('nfd', { label: 'cafe\u0301-nfd', host: 'nfd.example.test' }),
  target('config-nfd', { label: 'prod', configHost: 'cafe\u0301-alias' }),
  target('caron', { label: '\u01f0-composed', host: 'caron.example.test' })
]

describe('filterSshTargets Unicode normalization', () => {
  it.each([
    {
      label: 'NFC query matches NFD label and configHost',
      query: 'caf\u00e9',
      expected: ['nfc', 'nfd', 'config-nfd']
    },
    {
      label: 'NFD query matches NFC label',
      query: 'cafe\u0301',
      expected: ['nfc', 'nfd', 'config-nfd']
    },
    {
      label: 'uppercase decomposed query matches NFC and NFD',
      query: 'CAFE\u0301',
      expected: ['nfc', 'nfd', 'config-nfd']
    },
    {
      label: 'composes after lowercasing so J + combining caron matches composed j-caron',
      query: 'J\u030c',
      expected: ['caron']
    },
    {
      label: 'ASCII query still matches plain and decomposed targets',
      query: 'cafe',
      expected: ['plain', 'nfd', 'config-nfd']
    },
    {
      label: 'whitespace-only query returns all targets',
      query: '   ',
      expected: ['plain', 'nfc', 'nfd', 'config-nfd', 'caron']
    },
    {
      label: 'negative control: non-matching accented query returns empty',
      query: 'caf\u00e9-missing',
      expected: []
    }
  ])('$label', ({ query, expected }) => {
    expect(filterSshTargets(TARGETS, query).map((item) => item.id)).toEqual(expected)
  })
})
