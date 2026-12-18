import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseShellArgs } from '../../shared/shell-args'
import type { HandlerContext } from '../dispatch/dispatch'
import {
  BROWSER_RECORD_HANDLERS,
  buildRecordStartCommand,
  buildRecordStopHint
} from './browser-record'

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

  it('refuses a local parent that is a file, not a folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-record-'))
    writeFileSync(join(dir, 'parent'), '')
    const flags = new Map([['path', join(dir, 'parent', 'run.webm')]])
    expect(() => buildRecordStartCommand(flags, dir, false)).toThrow('Folder does not exist')
  })

  it('refuses an empty --fps instead of recording at the default', () => {
    const flags = new Map([
      ['path', '/srv/run.webm'],
      ['fps', '']
    ])
    expect(() => buildRecordStartCommand(flags, '/caller', true)).toThrow('Missing value for --fps')
  })

  it.each(['/srv/run', '/srv/run.gif'])('refuses the unsupported file %s', (path) => {
    expect(() => remoteArgs(path)).toThrow('--path must end in .webm or .mp4')
  })
})

describe('buildRecordStopHint', () => {
  const local = { isRemote: false, environmentSelector: null }

  it('names the page that started the take', () => {
    expect(buildRecordStopHint('page-1', local)).toBe('orca record stop --page page-1')
  })

  it('names the remote environment', () => {
    expect(
      buildRecordStopHint('page-1', { isRemote: true, environmentSelector: 'dev box' })
    ).toMatch(/^orca record stop --page page-1 --environment ["']dev box["']$/)
  })

  it('asks for the pairing code without printing it', () => {
    expect(buildRecordStopHint('page-1', { isRemote: true, environmentSelector: null })).toBe(
      'orca record stop --page page-1 --pairing-code <the same code>'
    )
  })
})

describe('record handlers', () => {
  it.each(['record start', 'record stop'])('%s refuses to run without --page', async (key) => {
    const call = vi.fn()
    const run = BROWSER_RECORD_HANDLERS[key]!({
      flags: new Map([
        ['path', '/srv/run.webm'],
        ['worktree', 'id:wt-1']
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard runs before any client use.
      client: {
        call,
        isRemote: true,
        environmentSelector: 'dev'
      } as unknown as HandlerContext['client'],
      cwd: '/caller',
      json: false
    })
    await expect(run).rejects.toThrow('need --page <browserPageId>')
    expect(call).not.toHaveBeenCalled()
  })
})
