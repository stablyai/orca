import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_FILES_COMMAND_SPECS } from '../specs/google-files'
import { GOOGLE_FILES_HANDLERS } from './google-files'

afterEach(() => {
  vi.restoreAllMocks()
})

function run(command: string, args: string[]) {
  const parsed = parseArgs(
    [...command.split(' '), ...args],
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
  const done = GOOGLE_FILES_HANDLERS[command]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

it.each([
  { command: 'sheets read', flag: 'tab', args: ['s1', '--tab', ''] },
  { command: 'sheets append', flag: 'tab', args: ['s1', '--tab', '   ', '--values', '[["a"]]'] },
  { command: 'drive search', flag: 'in', args: ['budget', '--in', ''] },
  { command: 'docs comment', flag: 'on', args: ['d1', '--body', 'Looks good', '--on', ''] }
])('rejects a blank --$flag on $command before calling Google', async ({ command, flag, args }) => {
  const { done, call } = run(command, args)
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: `Missing value for --${flag}`
  })
  expect(call).not.toHaveBeenCalled()
})

it('lets drive search run with no words and an empty --page', async () => {
  const { done, call } = run('drive search', ['', '--page', ''])
  await done
  const [method, params] = call.mock.calls[0] ?? []
  expect(method).toBe('google.drive.search')
  expect(params).not.toHaveProperty('query')
  expect(params).not.toHaveProperty('pageToken')
})

it('forwards a docs comment --on quote with its spaces unchanged', async () => {
  const { done, call } = run('docs comment', ['d1', '--body', 'Looks good', '--on', ' quote '])
  await done
  expect(call).toHaveBeenCalledWith(
    'google.docs.comment',
    expect.objectContaining({ ref: 'd1', on: ' quote ' })
  )
})

it('forwards non-blank optional selectors and omits absent ones', async () => {
  const named = run('sheets write', ['s1', '--tab', 'Q4', '--range', 'A1', '--values', '[["a"]]'])
  await named.done
  expect(named.call).toHaveBeenCalledWith(
    'google.sheets.write',
    expect.objectContaining({ ref: 's1', tab: 'Q4', range: 'A1' })
  )

  const omitted = run('sheets write', ['s1', '--range', 'A1', '--values', '[["a"]]'])
  await omitted.done
  expect(omitted.call).toHaveBeenCalledWith(
    'google.sheets.write',
    expect.not.objectContaining({ tab: expect.anything() })
  )
})
