import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'
import { getOptionalStructuredMessagePayload } from './message-payload'

// Stands in for wsl.exe: `-d <distro> --exec <command>` runs on this machine's own files.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcessSync: ({ args }: { args: string[] }) => {
    const [distro, name, exec, program, ...rest] = args
    expect([distro, name, exec]).toEqual(['-d', 'Ubuntu', '--exec'])
    // BusyBox realpath fails on `--`.
    expect(rest).not.toContain('--')
    const { status, stdout } = spawnSync(program, rest, { encoding: 'utf8' })
    return { code: status, stdout }
  }
}))

afterEach(() => vi.restoreAllMocks())

const NEXT =
  "Orca cannot confirm that Docs received the first request. Check that send's own result and your mail for a reply before deciding whether to ask again."
const OLD_NEXT = 'Docs already has this request, so no second message was sent.'
const UNCONFIRMED =
  'An identical request was already made, so nothing new was sent. Orca has no message to show for it and cannot confirm the bot received it.'

// The host omits the message while the first send still opens its chat, which can fail: a crash invites a resend, and a claim of receipt leaves the sender waiting forever.
it.each([
  [[], false, NEXT, `${UNCONFIRMED}\nduplicate=true\nNext: ${NEXT}`],
  [['full'], false, NEXT, `${UNCONFIRMED}\nNext: ${NEXT}`],
  [[], false, OLD_NEXT, `${UNCONFIRMED}\nduplicate=true`],
  [['full'], false, OLD_NEXT, UNCONFIRMED],
  [[], true, OLD_NEXT, `{"ok":true,"result":{"duplicate":true,"next":"${OLD_NEXT}"}}`]
])(
  'prints a duplicate send that has no message: %j json=%s next=%s',
  async (view, json, next, expected) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const client = { call: async () => ({ result: { duplicate: true, next } }) }
    const flags = new Map<string, string | boolean>([
      ['from', 'term_worker'],
      ['to', 'bot:Docs'],
      ['type', 'question'],
      ['subject', 'Ready?'],
      ...view.map((flag): [string, boolean] => [flag, true])
    ])

    await ORCHESTRATION_HANDLERS['orchestration send']({
      flags,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with these flags only uses call.
      client: client as unknown as RuntimeClient,
      cwd: '/tmp',
      json
    })

    expect(log.mock.calls).toEqual([[expected]])
    expect(process.exitCode).toBeUndefined()
  }
)

it('refuses a whitespace-only --subject without sending and still sends real text', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async () => ({ result: { message: { id: 'msg_1' } } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with these flags only uses call.
  const client = { call } as unknown as RuntimeClient
  const baseFlags = [
    ['from', 'term_worker'],
    ['to', 'dispatch:d1'],
    ['body', 'do X']
  ] as const

  await expect(
    ORCHESTRATION_HANDLERS['orchestration send']({
      flags: new Map([...baseFlags, ['subject', '   ']]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Missing required --subject'
  })
  expect(call).not.toHaveBeenCalled()

  await ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map([...baseFlags, ['subject', '  do X  ']]),
    client,
    cwd: '/tmp',
    json: true
  })
  expect(call).toHaveBeenCalledWith(
    'orchestration.send',
    expect.objectContaining({ subject: '  do X  ' })
  )
})

// Dropping `link/..` as text hands the reader another job's report.
describe('--report-path through a link followed by ..', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.unstubAllEnvs()
  })

  const sentPath = (path: string, cwd: string): string =>
    JSON.parse(getOptionalStructuredMessagePayload(new Map([['report-path', path]]), cwd)!)
      .reportPath

  it.skipIf(process.platform === 'win32')('names the file the sender opens', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-report-path-')))
    try {
      mkdirSync(join(base, 'work/plain'), { recursive: true })
      mkdirSync(join(base, 'store/job/sub'), { recursive: true })
      symlinkSync(join(base, 'store/job/sub'), join(base, 'work/link'))
      writeFileSync(join(base, 'store/job/report.md'), 'right')
      writeFileSync(join(base, 'work/report.md'), 'wrong')
      vi.stubEnv('HOME', join(base, 'work'))

      for (const typed of [
        `${base}/work/link/../report.md`,
        'link/../report.md',
        '~/link/../report.md'
      ]) {
        expect(readFileSync(sentPath(typed, join(base, 'work')), 'utf8'), typed).toBe('right')
      }
      expect(sentPath('link/../later.md', join(base, 'work'))).toBe(`${base}/store/job/later.md`)
      expect(sentPath('plain/../report.md', join(base, 'work'))).toBe(`${base}/work/report.md`)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('asks the distro where a WSL path leads', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-report-path-')))
    try {
      mkdirSync(join(base, 'work'))
      mkdirSync(join(base, 'store/job/sub'), { recursive: true })
      symlinkSync(join(base, 'store/job/sub'), join(base, 'work/link'))
      symlinkSync('/usr', join(base, 'work/top'))
      Object.defineProperty(process, 'platform', { value: 'win32' })
      vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
      const cwd = toWindowsWslUncPath(`${base}/work`, 'Ubuntu')
      vi.stubEnv('ORCA_CLI_CWD', cwd)

      expect(sentPath(`${base}/work/link/../report.md`, cwd)).toBe(`${base}/store/job/report.md`)
      expect(sentPath('link/../report.md', cwd)).toBe(`${base}/store/job/report.md`)
      expect(sentPath(`${base}/gone/../report.md`, cwd)).toBe(`${base}/report.md`)
      // Joined with a second slash, this would name a Windows network share.
      expect(resolveCallerFilePath('top/../srv/report.md', cwd)).toBe(
        toWindowsWslUncPath('/srv/report.md', 'Ubuntu')
      )
      // PowerShell standing in the distro's folder opens the path as text.
      vi.stubEnv('ORCA_CLI_WSL_DISTRO', '')
      vi.stubEnv('ORCA_CLI_CWD', '')
      expect(sentPath(`${base}/work/link/../report.md`, cwd)).toBe(
        toWindowsWslUncPath(`${base}/work/report.md`, 'Ubuntu')
      )
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
