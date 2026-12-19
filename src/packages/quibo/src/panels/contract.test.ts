import { describe, expect, it } from 'vitest'
import {
  applyPanelOverride,
  panelArgs,
  parsePanelData,
  parsePanelMeta,
  parsePanelOverrides,
  parsePanelRows
} from './contract'

describe('panel contract', () => {
  it('builds argv for the five verbs', () => {
    expect(panelArgs({ verb: 'meta' })).toEqual(['--meta'])
    expect(panelArgs({ verb: 'rows' }, '/w')).toEqual(['--rows', '--session', '/w'])
    expect(panelArgs({ verb: 'data' })).toEqual(['--data'])
    expect(panelArgs({ verb: 'fetch' })).toEqual(['--fetch'])
    expect(panelArgs({ verb: 'run', key: 'a;b', row: '$(x)' }, '/w')).toEqual([
      '--run',
      'a;b',
      '$(x)',
      '--session',
      '/w'
    ])
    expect(() => panelArgs({ verb: 'run', key: 'a\0', row: '' })).toThrow('--run')
  })

  it('applies overrides over --meta and never backgrounds a costly panel', () => {
    const meta = parsePanelMeta('x', '{"label":"X","poll":"0","background":"5","cost":""}')
    expect(meta).toEqual({
      name: 'x',
      label: 'X',
      pollSeconds: 5,
      refreshSeconds: 60,
      backgroundSeconds: 15
    })
    const { overrides, problems } = parsePanelOverrides({
      panels: { meta: { x: { label: 'Y', cost: 'claude' }, bad: { exec: 'rm' } } }
    })
    expect(applyPanelOverride(meta, overrides.get('x'))).toEqual({
      name: 'x',
      label: 'Y',
      pollSeconds: 5,
      refreshSeconds: 60,
      cost: 'claude'
    })
    expect(overrides.has('bad')).toBe(false)
    expect(problems).toHaveLength(1)
  })

  it('parses tab rows with ANSI tones and drops duplicate keys', () => {
    expect(parsePanelRows('a\t\u001b[31mbroken\u001b[0m\t3\nb\tfine\na\tagain\n')).toEqual({
      columns: [],
      rows: [
        { key: 'a', cells: ['broken', '3'], tone: 'danger' },
        { key: 'b', cells: ['fine'] }
      ],
      truncated: true
    })
    expect(() => parsePanelRows('no tab here')).toThrow('line 1')
  })

  it('groups a --data document into counters, fields and tables', () => {
    expect(
      parsePanelData(
        '{"open":2,"owner":"me","ci":{"green":true},"jobs":[{"id":1,"tone":"warning"}]}'
      ).sections
    ).toEqual([
      {
        counters: [{ label: 'open', value: 2 }],
        fields: [{ label: 'owner', value: 'me' }]
      },
      { title: 'ci', counters: [], fields: [{ label: 'green', value: 'true' }] },
      {
        title: 'jobs',
        counters: [],
        fields: [],
        table: {
          columns: ['id'],
          rows: [{ key: '0', cells: ['1'], tone: 'warning' }],
          truncated: false
        }
      }
    ])
  })

  it('reports malformed JSON as a contract error naming the verb', () => {
    expect(() => parsePanelMeta('x', '{"label":')).toThrow('--meta: output is not valid JSON')
    expect(() => parsePanelRows('{"rows":[')).toThrow('--rows: output is not valid JSON')
    expect(() => parsePanelData('{"a":1,}')).toThrow('--data: output is not valid JSON')
    expect(() => parsePanelData('')).toThrow('--data: output is not valid JSON')
    expect(() => parsePanelRows('{"rows":[{"key":"k","cells":[{}]}]}')).toThrow('--rows:')
  })

  it('refuses unsafe action keys and unpassable row arguments', () => {
    for (const key of ['../x', 'a;b', '--session']) {
      const stdout = JSON.stringify({ actions: [{ key, label: 'Go' }] })
      expect(() => parsePanelMeta('x', stdout)).toThrow('--meta:')
    }
    for (const row of ['a\0b', 'x'.repeat(2001)]) {
      expect(() => panelArgs({ verb: 'run', key: 'go', row })).toThrow('not a valid argument')
    }
  })
})
