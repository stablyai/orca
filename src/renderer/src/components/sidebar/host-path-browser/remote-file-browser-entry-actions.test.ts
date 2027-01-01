import { describe, expect, it } from 'vitest'
import {
  filterEntries,
  parsePathInput,
  resolveSegmentStep,
  typedBrowsePath
} from './remote-file-browser-entry-actions'
import { committedPrefix } from './remote-file-browser-path-preview-resolver'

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
    ['\\\\server\\share\\\\folder', 'win32'],
    ['\\\\server\\\\\\share\\folder', 'win32'],
    ['C:\\\\Projects', 'win32'],
    ['~//Projects', 'posix'],
    ['//srv', 'posix']
  ] as const)('rejects repeated separators in %s on a %s host', (raw, pathFlavor) => {
    expect(parsePathInput(raw, pathFlavor)).toEqual(
      expect.objectContaining({ mode: 'path', invalid: expect.any(String) })
    )
  })

  it('accepts Windows UNC share paths', () => {
    expect(parsePathInput('\\\\server\\share\\folder', 'win32')).toEqual(
      expect.objectContaining({
        mode: 'path',
        base: 'drive',
        driveRoot: '//server/share/',
        committedSegments: [],
        trailingFilter: 'folder'
      })
    )
    expect(typedBrowsePath('\\\\server\\share\\folder', null, 'win32')).toBe(
      '//server/share/folder'
    )
    expect(typedBrowsePath('"\\\\server\\share\\folder"', null, 'win32')).toBe(
      '//server/share/folder'
    )
  })

  it('rejects control characters in a UNC share name', () => {
    expect(parsePathInput('\\\\server\\sh\nare\\folder', 'win32')).toEqual(
      expect.objectContaining({ mode: 'path', invalid: expect.any(String) })
    )
  })

  it('does not reuse one UNC share listing for another share', () => {
    expect(committedPrefix('\\\\nas\\data')).not.toBe(committedPrefix('\\\\nas\\data2'))
    expect(committedPrefix('\\\\nas\\data\\a')).toBe(committedPrefix('\\\\nas\\data\\b'))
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

describe('typedBrowsePath', () => {
  it.each([
    ['~/proj', 'posix', '~/proj'],
    ['~/proj/src/', 'posix', '~/proj/src'],
    ['/srv/a /', 'posix', '/srv/a /'],
    ['/srv/a\\b', 'posix', '/srv/a\\b'],
    ['../other', 'posix', '/srv/app/../other'],
    ['C:\\Projects\\app', 'win32', 'C:\\Projects\\app'],
    ['c:', 'win32', 'C:\\'],
    ['/M:/data', 'win32', 'M:\\data'],
    ['~//proj', 'posix', null],
    ['proj', 'posix', null]
  ] as const)('opens exactly the folder typed as %s on a %s host', (raw, pathFlavor, expected) => {
    expect(typedBrowsePath(raw, '/srv/app', pathFlavor)).toBe(expected)
  })

  it('reads a Windows path pasted with "Copy as path" quotes, on a Windows host only', () => {
    expect(typedBrowsePath(' "C:\\Program Files\\App" ', null, 'win32')).toBe(
      'C:\\Program Files\\App'
    )
    expect(typedBrowsePath('"C:/me"', '/srv', 'posix')).toBe('/srv/"C:/me"')
    // The preview is kept while the closing quote is edited, so the opening one reads the same.
    expect(typedBrowsePath('"C:\\me', 'D:\\', 'win32')).toBe('C:\\me')
    expect(typedBrowsePath('"me\\app"', 'D:\\', 'win32')).toBe('D:\\"me\\app"')
    expect(typedBrowsePath('C:\\me\\Program ', null, 'win32')).toBe('C:\\me\\Program /')
  })

  it('does not guess a relative folder before the current one is known', () => {
    expect(typedBrowsePath('src/app', null, 'posix')).toBeNull()
    expect(typedBrowsePath('~/proj', null, 'posix')).toBe('~/proj')
  })
})

describe('resolveSegmentStep', () => {
  it('opens the folder in the typed Unicode spelling when only case differs', () => {
    const composed = { name: 'caf\u00e9', isDirectory: true }
    const decomposed = { name: 'cafe\u0301', isDirectory: true }

    expect(resolveSegmentStep('CAF\u00c9', '/srv', [decomposed, composed])).toEqual({
      type: 'descend',
      name: 'caf\u00e9'
    })
    expect(resolveSegmentStep('CAFE\u0301', '/srv', [composed, decomposed])).toEqual({
      type: 'descend',
      name: 'cafe\u0301'
    })
    expect(resolveSegmentStep('CAF\u00c9', '/srv', [decomposed])).toEqual({
      type: 'descend',
      name: 'cafe\u0301'
    })
    expect(
      resolveSegmentStep('CAF\u00c9', '/srv', [{ ...composed, isDirectory: false }, decomposed])
    ).toEqual({
      type: 'descend',
      name: 'cafe\u0301'
    })
  })

  it('folds Turkish casing and typographic apostrophes in filtering and path segments', () => {
    const entries = [
      { name: '\u0130stanbul', isDirectory: true },
      { name: 'Bob\u2019s Project', isDirectory: true },
      { name: 'src', isDirectory: true }
    ]

    expect(filterEntries(entries, 'istanbul')).toEqual([entries[0]])
    expect(filterEntries(entries, "bob's")).toEqual([entries[1]])
    expect(filterEntries(entries, 'src')).toEqual([entries[2]])
    expect(filterEntries(entries, '')).toEqual(entries)

    expect(resolveSegmentStep('istanbul', '/srv', entries)).toEqual({
      type: 'descend',
      name: '\u0130stanbul'
    })
    expect(resolveSegmentStep("bob's", '/srv', entries)).toEqual({
      type: 'descend',
      name: 'Bob\u2019s Project'
    })
    expect(resolveSegmentStep('src', '/srv', entries)).toEqual({ type: 'descend', name: 'src' })

    const straight = { name: "Bob's", isDirectory: true }
    const curly = { name: 'Bob\u2019s', isDirectory: true }
    expect(resolveSegmentStep("BOB'S", '/srv', [curly, straight])).toEqual({
      type: 'descend',
      name: "Bob's"
    })
    expect(resolveSegmentStep('BOB\u2019S', '/srv', [straight, curly])).toEqual({
      type: 'descend',
      name: 'Bob\u2019s'
    })

    const decomposedStraight = { name: "Cafe\u0301's", isDirectory: true }
    const decomposedCurly = { name: 'Cafe\u0301\u2019s', isDirectory: true }
    expect(
      resolveSegmentStep("Caf\u00e9's", '/srv', [decomposedCurly, decomposedStraight])
    ).toEqual({
      type: 'descend',
      name: "Cafe\u0301's"
    })
  })
})
