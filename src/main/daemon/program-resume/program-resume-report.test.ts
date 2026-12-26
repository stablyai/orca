import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { parseProgramResumeReport } from './program-resume-report'

// Token, reports and hashes published with the protocol.
const TOKEN = 'dummy-token-replace-me'
const NOW = 1795543200_000
const NVIM =
  'pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b'

const parse = (body: string, platform: NodeJS.Platform = 'linux') =>
  parseProgramResumeReport(body, TOKEN, NOW, platform)
const sign = (content: string) =>
  `${content}:mac=${createHash('sha256').update(`${content}:${TOKEN}`).digest('hex')}`
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
const T = 'time=1795543200'

it('reads the published reports', () => {
  expect(parse(NVIM)).toEqual({
    kind: 'set',
    pid: 74877,
    time: 1795543200,
    command: { argv: ['nvim', '-S', '/home/user/.local/state/nvim/sessions/8f2c1d.vim'] }
  })
  expect(
    parse(
      'pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1'
    )
  ).toMatchObject({ kind: 'set', command: { argv: ['lazygit'], cwd: '/home/user/src/project' } })
  expect(
    parse(
      'pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93'
    )
  ).toEqual({ kind: 'clear', pid: 74877, time: 1795543200 })
})

it.each([
  ['a wrong mac', `pid=1:${T}:argv=bnZpbQ==:mac=${'0'.repeat(64)}`],
  ['a tampered body', NVIM.replace('pid=74877', 'pid=74878')],
  ['no mac', `pid=1:${T}:argv=bnZpbQ==`],
  ['a mac that is not last', `mac=${'0'.repeat(64)}:pid=1:${T}:argv=bnZpbQ==`],
  ['a time 61 seconds old', sign('pid=1:time=1795543139:argv=bnZpbQ==')],
  ['a time 61 seconds ahead', sign('pid=1:time=1795543261:argv=bnZpbQ==')],
  ['no time', sign('pid=1:argv=bnZpbQ==')],
  ['an unusable pid', sign(`pid=0:${T}:argv=bnZpbQ==`)],
  ['the reserved query', '?']
])('ignores %s', (_name, body) => {
  expect(parse(body)).toBeNull()
})

it.each([
  ['a relative program', `argv=${b64('./run.sh')}`],
  ['an option as program', `argv=${b64('-x')}`],
  ['an empty program', 'argv='],
  ['both argv and clear', 'argv=bnZpbQ==:clear=1'],
  ['neither argv nor clear', 'cwd=Lw=='],
  ['a clear that is not 1', 'clear=2'],
  ['a repeated key', 'argv=bnZpbQ==:argv=bnZpbQ=='],
  ['a malformed pair', 'argv=bnZpbQ==:X=1'],
  ['a relative cwd', `argv=bnZpbQ==:cwd=${b64('project')}`],
  ['a needed key this build lacks', 'argv=bnZpbQ==:need=later'],
  ['wrong padding', 'argv=bnZpbQ='],
  ['invalid UTF-8', 'argv=bnZpbQ==,/w=='],
  ['a newline', `argv=bnZpbQ==,${b64('a\nb')}`],
  ['a C1 control', `argv=bnZpbQ==,${b64('a\u009bb')}`]
])('rejects %s', (_name, rest) => {
  expect(parse(sign(`pid=1:${T}:${rest}`))).toEqual({ kind: 'reject', pid: 1, time: 1795543200 })
})

it('accepts missing padding, empty arguments and unknown keys', () => {
  expect(parse(sign(`pid=1:${T}:later=x:argv=bnZpbQ,`))).toMatchObject({
    kind: 'set',
    command: { argv: ['nvim', ''] }
  })
})

it('takes Windows paths only with a drive or share', () => {
  const report = (program: string) => parse(sign(`pid=1:${T}:argv=${b64(program)}`), 'win32')?.kind
  expect(report('C:\\bin\\pi.exe')).toBe('set')
  expect(report('\\\\host\\share\\pi.exe')).toBe('set')
  expect(report('pi')).toBe('set')
  expect(report('\\bin\\pi.exe')).toBe('reject')
  expect(report('C:pi.exe')).toBe('reject')
  expect(report('bin/pi.exe')).toBe('reject')
})
