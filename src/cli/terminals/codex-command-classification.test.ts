import { describe, expect, it } from 'vitest'
import { shouldUseRendererBackedInteractiveTerminal } from './codex-command-classification'

describe('shouldUseRendererBackedInteractiveTerminal', () => {
  it('skips Codex global flags when finding the subcommand', () => {
    for (const flags of ['--yolo', '--full-auto', '--worktree', '--approve-for-me', '--env e1']) {
      expect(shouldUseRendererBackedInteractiveTerminal(`codex ${flags} exec x`)).toBe(false)
    }
    expect(shouldUseRendererBackedInteractiveTerminal('codex --yolo')).toBe(true)
  })
})
