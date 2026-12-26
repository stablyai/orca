import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { SessionProgramResume, stampProgramResumeToken } from './session-program-resume'

const TOKEN = 'a'.repeat(43)
const NOW = 1_798_000_000

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 })
})
afterAll(() => {
  vi.useRealTimers()
})

function frame(rest: string, options: { pid?: number; age?: number; token?: string } = {}): string {
  const time = NOW - (options.age ?? 0)
  const content = `pid=${options.pid ?? process.pid}:time=${time}:${rest}`
  const mac = createHash('sha256')
    .update(`${content}:${options.token ?? TOKEN}`)
    .digest('hex')
  return `\x1b]7577;${content}:mac=${mac}\x1b\\`
}
const argv = (...words: string[]) =>
  `argv=${words.map((word) => Buffer.from(word).toString('base64')).join(',')}`

function track(): { resume: SessionProgramResume; seen: string[] } {
  const seen: string[] = []
  const resume = new SessionProgramResume({ token: TOKEN }, ({ command, quit }) =>
    seen.push((command?.argv.join(' ') ?? 'null') + (quit ? ` (quit ${quit.argv.join(' ')})` : ''))
  )
  return { resume, seen }
}

it('finds a report at every split point', () => {
  const data = `text${frame(argv('pi', '--session', 'x'))}more`
  for (let split = 0; split <= data.length; split += 1) {
    const { resume, seen } = track()
    resume.observe(data.slice(0, split))
    resume.observe(data.slice(split))
    resume.dispose()
    expect(seen, `split at ${split}`).toEqual(['pi --session x'])
  }
})

it('reads a whole report that follows a cut-off or oversized one', () => {
  const { resume, seen } = track()
  resume.observe('\x1b]7577;pid=1:tim')
  resume.observe(frame(argv('first')))
  resume.observe(`\x1b]7577;${'a'.repeat(20_000)}`)
  resume.observe(frame(argv('second')))
  resume.dispose()
  expect(seen).toEqual(['first', 'second'])
})

it('ignores a report signed with another token and one older than the last', () => {
  const { resume, seen } = track()
  resume.observe(frame(argv('forged'), { token: 'b'.repeat(43) }))
  resume.observe(frame(argv('new')))
  resume.observe(frame(argv('old'), { age: 5 }))
  resume.dispose()
  expect(seen).toEqual(['new'])
})

it('drops only its owner’s command on clear and on an authentic but unusable report', () => {
  const { resume, seen } = track()
  resume.observe(frame(argv('outer'), { pid: process.ppid }))
  resume.observe(frame(argv('inner')))
  resume.observe(frame('clear=1'))
  resume.observe(frame(argv('./relative'), { pid: process.ppid }))
  resume.dispose()
  expect(seen).toEqual(['outer', 'inner', 'outer', 'null'])
})

it('drops a command once its program has exited', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const { resume, seen } = track()
  resume.observe(frame(argv('pi'), { pid: child.pid }))
  expect(resume.current).toEqual({ argv: ['pi'] })
  child.kill('SIGKILL')
  await once(child, 'exit')
  expect(resume.current).toBeNull()
  resume.dispose()
  expect(seen).toEqual(['pi', 'null'])
})

it('tells a program that took its command back and exited from one still running or killed', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const { resume, seen } = track()
  resume.observe(frame(argv('pi', 'one'), { pid: child.pid }))
  resume.observe(frame('clear=1', { pid: child.pid }))
  expect(resume.current).toBeNull()
  expect(seen).toEqual(['pi one', 'null'])
  // A second clear, as at a quit after a new chat, still ends the same conversation.
  resume.observe(frame('clear=1', { pid: child.pid }))
  child.kill('SIGKILL')
  await once(child, 'exit')
  expect(resume.current).toBeNull()
  expect(resume.current).toBeNull()
  resume.dispose()
  expect(seen).toEqual(['pi one', 'null', 'null (quit pi one)'])
})

it('keeps verifying the same terminal after a daemon handover', () => {
  const { resume } = track()
  resume.observe(frame(argv('before')))
  const handover = resume.exportHandover()
  resume.dispose()
  const seen: (string | null)[] = []
  const adopted = new SessionProgramResume(
    { handover: JSON.parse(JSON.stringify(handover)) },
    ({ command }) => seen.push(command?.argv.join(' ') ?? null)
  )
  expect(adopted.current).toEqual({ argv: ['before'] })
  adopted.observe(frame(argv('after')))
  adopted.dispose()
  expect(seen).toEqual(['after'])
})

it('gives a terminal its own token only when asked, and never an inherited one', () => {
  const unasked = { OSC7577_TOKEN: 'inherited-token-of-the-outer-terminal', PATH: '/bin' }
  stampProgramResumeToken(unasked)
  expect(unasked).toEqual({ PATH: '/bin' })
  const inherited = {
    OSC7577_TOKEN: 'inherited-token-of-the-outer-terminal',
    ORCA_PROGRAM_RESUME: '1'
  }
  const first = { ...inherited, PATH: '/bin' }
  const second = { ...inherited, PATH: '/bin' }
  stampProgramResumeToken(first)
  stampProgramResumeToken(second)
  if (process.geteuid?.() === 0) {
    expect(first).toEqual({ PATH: '/bin' })
    return
  }
  expect(first.OSC7577_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(first).not.toHaveProperty('ORCA_PROGRAM_RESUME')
  expect(first.OSC7577_TOKEN).not.toBe(second.OSC7577_TOKEN)
})
