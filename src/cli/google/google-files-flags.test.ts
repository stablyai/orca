import { expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_FILES_COMMAND_SPECS } from '../specs/google-files'
import { GOOGLE_FILES_HANDLERS } from './google-files'

function run(path: [string, string], args: string[]) {
  const parsed = parseArgs(
    [...path, ...args],
    GOOGLE_FILES_COMMAND_SPECS.map((spec) => spec.path),
    GOOGLE_FILES_COMMAND_SPECS
  )
  const { flags } = normalizeCommandPositionals(GOOGLE_FILES_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: {
      account: 'a@x.com',
      files: [],
      file: { id: 'f1', name: 'F', mimeType: 'application/vnd.google-apps.folder' },
      doc: { id: 'd1', title: 'D' },
      sheet: { id: 's1', title: 'S', tab: 'Sheet1', tabs: ['Sheet1'] },
      rows: [],
      updatedRange: 'Sheet1!A1',
      updatedRows: 1
    }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = GOOGLE_FILES_HANDLERS[path.join(' ')]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

it.each([
  {
    path: ['sheets', 'write'] as [string, string],
    flag: 'tab',
    args: ['s1', '--tab', '', '--range', 'A1', '--values', '[["a"]]']
  },
  {
    path: ['sheets', 'append'] as [string, string],
    flag: 'tab',
    args: ['s1', '--tab', '   ', '--values', '[["a"]]']
  },
  {
    path: ['sheets', 'upsert'] as [string, string],
    flag: 'tab',
    args: ['s1', '--tab', '', '--key', 'Email', '--values', '[["a@x.com"]]']
  },
  {
    path: ['sheets', 'read'] as [string, string],
    flag: 'tab',
    args: ['s1', '--tab', '']
  },
  {
    path: ['sheets', 'read'] as [string, string],
    flag: 'range',
    args: ['s1', '--range', '']
  },
  {
    path: ['drive', 'mkdir'] as [string, string],
    flag: 'in',
    args: ['Q4', '--in', '']
  },
  {
    path: ['drive', 'search'] as [string, string],
    flag: 'in',
    args: ['budget', '--in', '']
  },
  {
    path: ['drive', 'list'] as [string, string],
    flag: 'page',
    args: ['root', '--page', '']
  },
  {
    path: ['docs', 'create'] as [string, string],
    flag: 'folder',
    args: ['Notes', '--body', 'Hello', '--folder', '']
  },
  {
    path: ['docs', 'comment'] as [string, string],
    flag: 'on',
    args: ['d1', '--body', 'Looks good', '--on', '']
  }
])(
  'rejects a blank --$flag on $path before calling Google',
  async ({ path, flag, args }) => {
    const { done, call } = run(path, args)
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Missing value for --${flag}`
    })
    expect(call).not.toHaveBeenCalled()
  }
)

it('forwards non-blank optional selectors and omits absent ones', async () => {
  const named = run(['sheets', 'write'], [
    's1',
    '--tab',
    'Q4',
    '--range',
    'A1',
    '--values',
    '[["a"]]'
  ])
  await named.done
  expect(named.call).toHaveBeenCalledWith(
    'google.sheets.write',
    expect.objectContaining({ ref: 's1', tab: 'Q4', range: 'A1' })
  )

  const omitted = run(['sheets', 'write'], ['s1', '--range', 'A1', '--values', '[["a"]]'])
  await omitted.done
  expect(omitted.call).toHaveBeenCalledWith(
    'google.sheets.write',
    expect.not.objectContaining({ tab: expect.anything() })
  )
})
