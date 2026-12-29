import { describe, expect, it } from 'vitest'
import { runsOnlyAgent } from './agent-only-job'

const SHELL = 10
const AGENT = 20
/** A shell on its own terminal with Claude in front, which itself started a server. */
const posix = [
  { pid: SHELL, ppid: 1, pgid: 10, tpgid: 20, command: '-bash' },
  { pid: AGENT, ppid: SHELL, pgid: 20, tpgid: 20, command: 'claude' },
  { pid: 21, ppid: AGENT, pgid: 21, tpgid: 20, command: 'node server.js' }
]
const job = { pid: 30, ppid: SHELL, pgid: 30, tpgid: 20, command: 'npm run dev' }

describe('whether closing a terminal ends only its agent', () => {
  it('counts what the agent started as the agent', () => {
    expect(runsOnlyAgent(posix, SHELL, 'claude')).toBe(true)
  })

  it('sees a job in the background, one that is stopped, and one with a terminal of its own', () => {
    expect(runsOnlyAgent([...posix, job], SHELL, 'claude')).toBe(false)
    expect(runsOnlyAgent([...posix, { ...job, stat: 'T' }], SHELL, 'claude')).toBe(false)
    const recorder = { ...job, command: 'script log' }
    const inside = { pid: 31, ppid: 30, pgid: 31, tpgid: 31, command: 'make' }
    expect(runsOnlyAgent([...posix, recorder, inside], SHELL, 'claude')).toBe(false)
  })

  it('looks through a shell inside the shell, at the jobs of both', () => {
    const nested = [
      { pid: SHELL, ppid: 1, pgid: 10, tpgid: 20, command: '-zsh' },
      { pid: 15, ppid: SHELL, pgid: 15, tpgid: 20, command: 'bash' },
      { pid: AGENT, ppid: 15, pgid: 20, tpgid: 20, command: 'claude' }
    ]
    expect(runsOnlyAgent(nested, SHELL, 'claude')).toBe(true)
    expect(runsOnlyAgent([...nested, { ...job, ppid: 15 }], SHELL, 'claude')).toBe(false)
  })

  it('goes by names on Windows, past the console host', () => {
    const windows = [
      { pid: SHELL, ppid: 1, command: 'powershell.exe' },
      { pid: 11, ppid: SHELL, command: 'C:\\Windows\\System32\\conhost.exe 0x4' },
      { pid: AGENT, ppid: SHELL, command: 'C:\\Users\\u\\bin\\claude.exe' }
    ]
    expect(runsOnlyAgent(windows, SHELL, 'claude')).toBe(true)
    const server = { pid: 30, ppid: SHELL, command: 'node.exe server.js' }
    expect(runsOnlyAgent([...windows, server], SHELL, 'claude')).toBe(false)
    expect(runsOnlyAgent([windows[0]!], SHELL, 'claude')).toBe(false)
  })
})
