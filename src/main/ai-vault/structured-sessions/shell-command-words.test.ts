import { describe, expect, it } from 'vitest'
import { commandProgramIndex, shellCommands } from './shell-command-words'

describe('commandProgramIndex', () => {
  it('skips wsl and wsl.exe value flags to find the launched agent program', () => {
    const cases: [string, string][] = [
      ['wsl -d Ubuntu claude --resume sess-1', 'claude'],
      ['wsl.exe --distribution Ubuntu --cd /repo -u dev --exec codex resume sess-1', 'codex'],
      ['C:\\Windows\\System32\\wsl.exe -d Ubuntu --shell-type login gemini --resume 1', 'gemini'],
      ['wsl -d Ubuntu -- env -u CODEX_HOME codex resume sess-1', 'codex'],
      ['wsl ~ -d Ubuntu claude --resume s', 'claude'],
      ['wsl.exe ~ codex resume s', 'codex'],
      ['wsl --distribution-id {0d6c0a4c-3a8e-4f4e-9d4b-1c2d3e4f5a6b} claude --resume s', 'claude']
    ]
    for (const [command, expectedProgram] of cases) {
      const [words] = [...shellCommands(command)]
      const programIndex = commandProgramIndex(words!)
      expect(words?.[programIndex]).toBe(expectedProgram)
    }
  })

  it('returns -1 when wsl specifies only launcher options and no program', () => {
    expect(commandProgramIndex(['wsl', '-d', 'Ubuntu'])).toBe(-1)
    expect(commandProgramIndex(['wsl.exe', '--distribution', 'Ubuntu', '--cd', '/repo'])).toBe(-1)
  })

  it('skips resource and locking wrappers before the agent program', () => {
    const cases: [string, string][] = [
      ['ionice -c 3 claude --resume sess-1', 'claude'],
      ['stdbuf -oL claude --resume sess-1', 'claude'],
      ['taskset -c 0-3 claude --resume sess-1', 'claude'],
      ['taskset 0x3 claude --resume sess-1', 'claude'],
      ['chrt -f 50 claude --resume sess-1', 'claude'],
      ['flock /tmp/orca.lock claude --resume sess-1', 'claude']
    ]
    for (const [command, expectedProgram] of cases) {
      const [words] = [...shellCommands(command)]
      const programIndex = commandProgramIndex(words!)
      expect(words?.[programIndex]).toBe(expectedProgram)
    }
  })
})
