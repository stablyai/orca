import { describe, expect, it } from 'vitest'
import { COMMAND_SPECS } from '../specs'
import { completeCommandLine, formatCompletionResult } from './completion-engine'

const offered = (words: string[]): string[] =>
  completeCommandLine(COMMAND_SPECS, words).candidates.map((candidate) => candidate.value)

describe('completeCommandLine', () => {
  // Completing the last word must agree with where parseArgs puts the words before it.
  it.each([
    [['--environment', 'srv', 'worktree', 'li'], ['list']],
    [['--json', 'worktree', 'li'], ['list']],
    [['worktree', 'list', '--repo', 'rm', 'x'], []],
    [['worktree', 'list', '--repo', '--json', '--j'], []],
    [['worktree', 'list', '--repo', '--li'], ['--limit']],
    [['help', 'worktree', 'li'], ['list']],
    [['--vers'], ['--version']],
    [['worktree', '--vers'], []],
    [['worktree', 'list', '--help', '--'], []],
    [['--help=false', 'worktree', 'li'], ['list']],
    [['--help=false', '--help', 'worktree', 'li'], []]
  ])('completes %j', (words, expected) => {
    expect(offered(words)).toEqual(expected)
  })

  it('offers no candidates of its own after a passthrough command', () => {
    expect(offered(['claude-teams', '--'])).toEqual([])
  })

  it('offers a positional value once, whether given positionally or as a flag', () => {
    expect(offered(['completion', ''])).toEqual(['bash', 'zsh', 'fish', 'powershell'])
    expect(offered(['completion', '--shell=z'])).toEqual(['--shell=zsh'])
    expect(offered(['completion', 'bash', ''])).toEqual([])
    expect(offered(['completion', 'bash', '--sh'])).toEqual([])
    expect(offered(['completion', '--shell', 'bash', ''])).toEqual([])
  })

  it('offers files only where the value may be a path', () => {
    const directive = (words: string[]): number =>
      completeCommandLine(COMMAND_SPECS, words).directive
    // Cobra's directive numbers: 0 lets the shell offer files, 4 suppresses them.
    expect(directive(['emulator', 'install', ''])).toBe(0)
    expect(directive(['worktree', 'show', ''])).toBe(4)
    expect(directive(['worktree', 'list', '--repo', ''])).toBe(4)
  })
})

// Installed shell scripts parse this format, so it must not change across versions.
describe('formatCompletionResult', () => {
  it('writes one value and description per line, then the directive', () => {
    expect(
      formatCompletionResult({
        candidates: [
          { value: '--limit', description: 'Maximum\trows\nto return' },
          { value: 'bash', description: '' }
        ],
        directive: 4
      })
    ).toBe('--limit\tMaximum rows to return\nbash\n:4\n')
  })
})
