import { expect, it } from 'vitest'
import { ghSliceFlagValue } from './issue-update'

// The record reader gh's slice flags use (Go encoding/csv defaults: comma separator, "" escapes a quote).
function readCsvRecord(input: string): string[] {
  const fields: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (ch === '"') {
        quoted = false
      } else {
        field += ch
      }
    } else if (ch === '"' && field === '') {
      quoted = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else {
      field += ch
    }
  }
  fields.push(field)
  return fields
}

it('keeps every label name one literal label through gh slice flags', () => {
  expect(ghSliceFlagValue('bug')).toBe('bug')
  expect(ghSliceFlagValue('priority: high')).toBe('priority: high')
  expect(ghSliceFlagValue('scope::value')).toBe('scope::value')
  expect(ghSliceFlagValue('a,b')).toBe('"a,b"')
  expect(ghSliceFlagValue('say "hi"')).toBe('"say ""hi"""')
  for (const name of ['bug', 'a,b', 'say "hi"', '"quoted"', 'x, "y", z', 'good first issue']) {
    expect(readCsvRecord(ghSliceFlagValue(name))).toEqual([name])
  }
})
