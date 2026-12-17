import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseShellArgs } from '../../shared/shell-args'
import { buildRecordStartCommand } from './browser-record'

function remoteArgs(path: string): string[] {
  return parseShellArgs(buildRecordStartCommand(new Map([['path', path]]), '/caller', true))
}

describe('buildRecordStartCommand', () => {
  it.each([
    `/srv/it's a "smoke" test.webm`,
    '/srv/run --fps 1 --cursor.mp4',
    'C:\\Users\\Jo Doe\\run.webm'
  ])('sends %s as one operand', (path) => {
    expect(remoteArgs(path)).toEqual(['record', 'start', path])
  })

  it('refuses a relative path on a remote host', () => {
    expect(() => remoteArgs('./run.webm')).toThrow('absolute path on the remote server')
  })

  it('refuses a local folder that does not exist, which would lose the take at stop', () => {
    const flags = new Map([['path', join('orca-no-such-folder', 'run.webm')]])
    expect(() => buildRecordStartCommand(flags, tmpdir(), false)).toThrow('Folder does not exist')
  })

  it.each(['/srv/run', '/srv/run.gif'])('refuses the unsupported file %s', (path) => {
    expect(() => remoteArgs(path)).toThrow('--path must end in .webm or .mp4')
  })
})
