import { describe, expect, it } from 'vitest'
import { parsePathInput } from './remote-file-browser-entry-actions'

describe('parsePathInput', () => {
  it.each([
    ['~\\Projects', 'home', [], 'Projects'],
    ['~\\Projects\\app', 'home', ['Projects'], 'app'],
    ['~/Projects\\app', 'home', ['Projects'], 'app'],
    ['..\\Projects', 'cwd', ['..'], 'Projects'],
    ['Projects\\app', 'cwd', ['Projects'], 'app'],
    ['\\', 'root', [], ''],
    ['C:\\Projects\\app', 'drive', ['Projects'], 'app'],
    ['C:\\Projects\\', 'drive', ['Projects'], '']
  ])(
    'splits %s on both separators on a Windows host',
    (raw, base, committedSegments, trailingFilter) => {
      expect(parsePathInput(raw, 'win32')).toEqual(
        expect.objectContaining({ mode: 'path', base, committedSegments, trailingFilter })
      )
    }
  )

  it.each([
    ['~\\\\Projects', 'win32'],
    ['~/Projects\\/app', 'win32'],
    ['\\\\server\\share', 'win32'],
    ['C:\\\\Projects', 'win32'],
    ['~//Projects', 'posix'],
    ['//srv', 'posix']
  ] as const)('rejects repeated separators in %s on a %s host', (raw, pathFlavor) => {
    expect(parsePathInput(raw, pathFlavor)).toEqual(
      expect.objectContaining({ mode: 'path', invalid: expect.any(String) })
    )
  })

  it('keeps backslash as a filename character on a POSIX host', () => {
    expect(parsePathInput('~\\Projects', 'posix')).toEqual({
      mode: 'filter',
      filter: '~\\Projects'
    })
    expect(parsePathInput('~/a\\b', 'posix')).toEqual(
      expect.objectContaining({ base: 'home', committedSegments: [], trailingFilter: 'a\\b' })
    )
  })
})
