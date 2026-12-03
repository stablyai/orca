import { describe, expect, it } from 'vitest'
import { resolveWindowsJobCommand } from './windows-job-command'

describe('Windows job batch interpreter', () => {
  const explicit = 'C:\\Approved Tools\\cmd.exe'
  const ambient = 'C:\\Runtime\\cmd.exe'
  const system = 'D:\\Windows\\System32\\cmd.exe'
  const interpreters = { ambient, system }
  const fileExists = (path: string): boolean => [explicit, ambient, system].includes(path)
  const spec = { program: 'C:\\Fixture\\run test.bat', args: ['one two', '&'] }

  it('selects an exact absolute interpreter across Windows environment key casing', () => {
    const env = { COMSPEC: explicit, Path: 'ignored-for-interpreter' }
    const prepared = resolveWindowsJobCommand({ ...spec, env }, interpreters, fileExists)
    expect(prepared).toEqual({
      file: explicit,
      line: '"C:\\Approved Tools\\cmd.exe" /d /v:off /s /c ""C:\\Fixture\\run test.bat" "one two" "&""',
      env,
      exactApplication: true
    })
    expect(resolveWindowsJobCommand(spec, interpreters, fileExists)?.file).toBe(ambient)
    expect(resolveWindowsJobCommand(spec, { system }, fileExists)?.file).toBe(system)
    expect(
      resolveWindowsJobCommand({ ...spec, env: { COMSPEC: 'cmd.exe' } }, { system }, fileExists)
        ?.file
    ).toBe(system)
    expect(
      resolveWindowsJobCommand(
        { ...spec, env: { COMSPEC: explicit, ComSpec: system } },
        interpreters,
        fileExists
      )?.file
    ).toBe(ambient)
    expect(resolveWindowsJobCommand(spec, { system }, () => false)).toBeNull()
  })
})
