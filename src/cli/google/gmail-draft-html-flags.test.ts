import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'
import { GOOGLE_WRITE_HANDLERS } from './google-write'

describe('orca gmail draft HTML flags', () => {
  let cwd: string

  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'orca-gmail-html-'))
    await writeFile(join(cwd, 'draft.html'), '<p>Hello <b>team</b></p>')
    await writeFile(join(cwd, 'blank.html'), '  \n\t')
  })

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function runDraft(args: string[]) {
    const parsed = parseArgs(
      ['gmail', 'draft', ...args],
      GOOGLE_WRITE_COMMAND_SPECS.map((spec) => spec.path),
      GOOGLE_WRITE_COMMAND_SPECS
    )
    const { flags } = normalizeCommandPositionals(GOOGLE_WRITE_COMMAND_SPECS, parsed)
    const client = new RuntimeClient('/mock/orca', undefined, null, null)
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'mock-host' },
      result: { ref: 'gmail:draft:r-1' }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const done = GOOGLE_WRITE_HANDLERS['gmail draft']!({ flags, client, json: true, cwd })
    return { done, call }
  }

  it('accepts --html without --body', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--html',
      '<p>Hello</p>'
    ])
    await done
    expect(call).toHaveBeenCalledWith(
      'google.gmail.draft',
      expect.objectContaining({ html: '<p>Hello</p>' })
    )
    const sent = call.mock.calls[0]?.[1]
    expect(sent).not.toHaveProperty('body')
  })

  it('reads --html-file without --body', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--html-file',
      'draft.html'
    ])
    await done
    expect(call).toHaveBeenCalledWith(
      'google.gmail.draft',
      expect.objectContaining({ html: '<p>Hello <b>team</b></p>' })
    )
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty('body')
  })

  it('combines --body and --html-file in one draft', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--body',
      'Hello team',
      '--html-file',
      'draft.html'
    ])
    await done
    expect(call).toHaveBeenCalledWith(
      'google.gmail.draft',
      expect.objectContaining({ body: 'Hello team', html: '<p>Hello <b>team</b></p>' })
    )
  })

  it('rejects using both --html and --html-file', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--html',
      '<p>Inline</p>',
      '--html-file',
      'draft.html'
    ])
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Use either --html or --html-file, not both'
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects a blank --html-file', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--html-file',
      'blank.html'
    ])
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing --html: blank.html is empty'
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects simultaneous stdin for --body-file - and --html-file -', async () => {
    const { done, call } = runDraft([
      '--to',
      'sam@acme.dev',
      '--subject',
      'Q3 plan',
      '--body-file',
      '-',
      '--html-file',
      '-'
    ])
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Use stdin (-) for either --body-file or --html-file, not both'
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects missing body, html, and draft', async () => {
    const { done, call } = runDraft(['--to', 'sam@acme.dev', '--subject', 'Q3 plan'])
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing --body, --body-file, --html, or --html-file'
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('reports html when --html-file - reads from a TTY stdin', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    const tty = Object.assign(Readable.from([]), { isTTY: true })
    Object.defineProperty(process, 'stdin', { value: tty, configurable: true })
    try {
      const { done, call } = runDraft([
        '--to',
        'sam@acme.dev',
        '--subject',
        'Q3 plan',
        '--html-file',
        '-'
      ])
      await expect(done).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'stdin html requested but stdin is a TTY'
      })
      expect(call).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'stdin', stdin)
    }
  })
})
