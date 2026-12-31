import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveDownload } from './slack-action-files'
import type { callAct } from './slack'
import { SLACK_HANDLERS } from './slack'

const SLACK_REF = 'slack:T1:C1:1.0'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function runRead(flags: Record<string, string>, result: unknown, cwd = tmpdir()) {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => printed.push(line))
  const calls: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read handler only calls call.
  const client = {
    call: async (_method: string, params: unknown) => {
      calls.push(params)
      return { ok: true, result: { ok: true, result } }
    }
  } as unknown as Parameters<typeof callAct>[0]
  await SLACK_HANDLERS['slack read']({
    flags: new Map(Object.entries(flags)),
    client,
    cwd,
    json: false
  })
  return { printed: printed.join('\n'), calls }
}

describe('Slack reads', () => {
  it.each([
    { replaced: true, left: ['first.part', 'report.txt'] },
    { replaced: false, left: [] }
  ])('removes only its own partial file when a download fails: %o', async ({ replaced, left }) => {
    const cwd = await mkdtemp(join(tmpdir(), 'slack-read-'))
    const path = join(cwd, 'report.txt')
    try {
      const file = { id: 'F2', name: 'report.txt', url: 'https://cloud.test/f/F2', ticket: 't2' }
      await expect(
        saveDownload(cwd, 'report.txt', file, async () => {
          if (replaced) {
            await rename(path, join(cwd, 'first.part'))
            await writeFile(path, 'second')
          }
          return new Response('first', { status: 503 })
        })
      ).rejects.toThrow("Slack didn't send report.txt")
      expect((await readdir(cwd)).toSorted()).toEqual(left)
      if (replaced) {
        expect(await readFile(path, 'utf8')).toBe('second')
      }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('saves beside a stale file of the same name instead of leaving the old one to be read', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'slack-read-'))
    await writeFile(join(cwd, 'image.png'), 'stale')
    await writeFile(join(cwd, 'image-2.png'), 'older')
    vi.stubGlobal('fetch', async () => new Response('fresh', { status: 200 }))
    const { printed } = await runRead(
      { ref: SLACK_REF, download: 'F2' },
      { download: { id: 'F2', name: 'image.png', url: 'https://cloud.test/f/F2', ticket: 't2' } },
      cwd
    )
    expect(printed).toContain(`to ${join(cwd, 'image-3.png')}`)
    expect(await readFile(join(cwd, 'image-3.png'), 'utf8')).toBe('fresh')
    expect(await readFile(join(cwd, 'image.png'), 'utf8')).toBe('stale')
  })

  it('saves a nameless file under its id, never as a bare number in the folder', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'slack-read-'))
    vi.stubGlobal('fetch', async () => new Response('bytes', { status: 200 }))
    for (const name of ['', '/', '..\\']) {
      await runRead(
        { ref: SLACK_REF, download: 'F3' },
        { download: { id: 'F3', name, url: 'https://cloud.test/f/F3', ticket: 't3' } },
        cwd
      )
    }
    expect((await readdir(cwd)).sort()).toEqual(['F3', 'F3-2', 'F3-3'])
  })

  it.each([
    [
      'a name too long for the disk',
      `${'a'.repeat(300)}.png`,
      'F5',
      `${'a'.repeat(process.platform === 'win32' ? 250 : 251)}.png`
    ],
    ['a hidden name', '.env', 'F5', 'env'],
    ['an id that names a folder', '...', '../outside.txt', 'outside.txt']
  ])('saves a file with %s in the folder, twice', async (_case, name, id, saved) => {
    const cwd = join(await mkdtemp(join(tmpdir(), 'slack-read-')), 'here')
    await mkdir(cwd)
    vi.stubGlobal('fetch', async () => new Response('bytes', { status: 200 }))
    for (let n = 0; n < 2; n++) {
      await runRead(
        { ref: SLACK_REF, download: id },
        { download: { id, name, url: 'https://cloud.test/f/F5', ticket: 't5' } },
        cwd
      )
    }
    const files = await readdir(cwd)
    expect(files).toHaveLength(2)
    expect(files).toContain(saved)
    expect(await readdir(join(cwd, '..'))).toEqual(['here'])
  })

  it('saves a Windows device-named file under a name Windows tools can open', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      const cwd = await mkdtemp(join(tmpdir(), 'slack-read-'))
      await writeFile(join(cwd, '_NUL.txt'), 'stale')
      vi.stubGlobal('fetch', async () => new Response('bytes', { status: 200 }))
      for (const name of ['NUL.txt', 'con', 'COM1 .log', 'CONSOLE.txt']) {
        await runRead(
          { ref: SLACK_REF, download: 'F4' },
          { download: { id: 'F4', name, url: 'https://cloud.test/f/F4', ticket: 't4' } },
          cwd
        )
      }
      expect((await readdir(cwd)).sort()).toEqual([
        'CONSOLE.txt',
        '_COM1 .log',
        '_NUL-2.txt',
        '_NUL.txt',
        '_con'
      ])
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })
})
