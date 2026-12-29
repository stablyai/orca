import { describe, expect, it } from 'vitest'
import { shellCommands } from './shell-command-splitting'
import { commandProgramIndex } from './shell-command-words'

function commandWords(line: string): string[][] {
  return [...shellCommands(line)]
    .flatMap((command) => command ?? [])
    .sort((left, right) => left.index - right.index)
    .map(({ words }) => words)
}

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
      const [words] = commandWords(command)
      const programIndex = commandProgramIndex(words!)
      expect(words?.[programIndex]).toBe(expectedProgram)
    }
  })

  it('returns -1 when wsl specifies only launcher options and no program', () => {
    expect(commandProgramIndex(['wsl', '-d', 'Ubuntu'])).toBe(-1)
    expect(commandProgramIndex(['wsl.exe', '--distribution', 'Ubuntu', '--cd', '/repo'])).toBe(-1)
  })

  it('returns -1 for option-only sudo', () => {
    expect(commandProgramIndex(['sudo', '-D', '/repo'])).toBe(-1)
  })
})

describe('shellCommands escaping and command substitutions', () => {
  it('keeps escaped parentheses inside words while splitting unescaped grouping after escaped backslashes', () => {
    expect(commandWords('claude --append-system-prompt \\(test\\) --resume sess-1')).toEqual([
      ['claude', '--append-system-prompt', '\\(test\\)', '--resume', 'sess-1']
    ])
    expect(commandWords('echo \\\\(claude --resume sess-1)')).toEqual([
      ['echo', '\\\\()'],
      ['claude', '--resume', 'sess-1']
    ])
    expect(commandWords('\\\\server\\share\\claude.exe --resume sess-1')).toEqual([
      ['\\\\server\\share\\claude.exe', '--resume', 'sess-1']
    ])
  })

  it('restores the enclosing command across nested command substitutions and preserves unclosed inner commands', () => {
    expect(commandWords('echo $(pwd) claude --resume sess-1')).toEqual([
      ['echo', '$()', 'claude', '--resume', 'sess-1'],
      ['pwd']
    ])
    expect(commandWords('echo $(printf %s $(pwd)) claude --resume sess-1')).toEqual([
      ['echo', '$()', 'claude', '--resume', 'sess-1'],
      ['printf', '%s', '$()'],
      ['pwd']
    ])
    expect(commandWords('echo $(claude --resume sess-1')).toEqual([
      ['echo', '$()'],
      ['claude', '--resume', 'sess-1']
    ])
  })
})
