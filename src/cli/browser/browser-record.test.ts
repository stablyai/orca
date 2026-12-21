import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseShellArgs } from '../../shared/shell-args'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_RECORD_HANDLERS } from './browser-record'

type Caller = { isRemote: boolean; environmentSelector: string | null }
const REMOTE: Caller = { isRemote: true, environmentSelector: 'dev' }

function runRecord(
  key: 'record start' | 'record stop',
  flags: [string, string][],
  caller: Caller = REMOTE,
  cwd = '/caller'
) {
  const call = vi.fn(async (_method: string, _params: { command: string }) => ({
    id: '1',
    ok: true,
    result: { path: '/srv/run.webm', fps: 30, frames: 60 }
  }))
  const run = BROWSER_RECORD_HANDLERS[key]!({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record handlers use only call, isRemote and environmentSelector.
    client: { call, ...caller } as unknown as HandlerContext['client'],
    cwd,
    json: false
  })
  // The agent-browser line the host runs, split by the host's own parser.
  const sentArgs = (): string[] => parseShellArgs(call.mock.lastCall?.[1].command ?? '')
  return { run, call, sentArgs }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('record start', () => {
  it.each([
    `/srv/it's a "smoke" test.webm`,
    '/srv/run --fps 1 --cursor.mp4',
    'C:\\Users\\Jo Doe\\run.webm'
  ])('sends %s as one operand', async (path) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, sentArgs } = runRecord('record start', [
      ['page', 'page-1'],
      ['path', path]
    ])
    await run
    expect(sentArgs()).toEqual(['record', 'start', path])
  })

  it('prints a stop that reaches the same page on the same host', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runRecord('record start', [
      ['page', 'page-1'],
      ['path', '/srv/run.webm']
    ]).run
    expect(log).toHaveBeenCalledWith(
      'Recording at 30 fps to /srv/run.webm on the Orca host. Run orca record stop --page page-1 --environment dev to save it.'
    )
  })

  it('keeps an explicit --environment local in the stop, over an ambient remote host', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = mkdtempSync(join(tmpdir(), 'orca-record-'))
    await runRecord(
      'record start',
      [
        ['page', 'page-1'],
        ['path', join(dir, 'run.webm')],
        ['environment', 'local']
      ],
      { isRemote: false, environmentSelector: null },
      dir
    ).run
    expect(log.mock.lastCall?.[0]).toMatch(
      /Run orca record stop --page page-1 --environment local to save it\.$/
    )
  })

  it.each([
    ['no --page', [['path', '/srv/run.webm']], 'need --page <browserPageId>'],
    [
      'a relative path on a remote host',
      [
        ['page', 'page-1'],
        ['path', './run.webm']
      ],
      'absolute path on the remote server'
    ],
    [
      'an unsupported file',
      [
        ['page', 'page-1'],
        ['path', '/srv/run.gif']
      ],
      '--path must end in .webm or .mp4'
    ],
    [
      'an empty --fps',
      [
        ['page', 'page-1'],
        ['path', '/srv/run.webm'],
        ['fps', '']
      ],
      'Missing value for --fps'
    ]
  ] satisfies [string, [string, string][], string][])(
    'refuses %s before sending anything',
    async (_name, flags, message) => {
      const { run, call } = runRecord('record start', flags)
      await expect(run).rejects.toThrow(message)
      expect(call).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['is missing', 'missing'],
    ['is a file', 'file']
  ])('refuses a local parent that %s, which would lose the take at stop', async (_name, parent) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-record-'))
    writeFileSync(join(dir, 'file'), '')
    const { run, call } = runRecord(
      'record start',
      [
        ['page', 'page-1'],
        ['path', join(dir, parent, 'run.webm')]
      ],
      { isRemote: false, environmentSelector: null },
      dir
    )
    await expect(run).rejects.toThrow('Folder does not exist')
    expect(call).not.toHaveBeenCalled()
  })
})

it('record stop refuses to run without --page', async () => {
  const { run, call } = runRecord('record stop', [['worktree', 'id:wt-1']])
  await expect(run).rejects.toThrow('need --page <browserPageId>')
  expect(call).not.toHaveBeenCalled()
})
