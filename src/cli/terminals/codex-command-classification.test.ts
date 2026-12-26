import { describe, expect, it } from 'vitest'
import { shouldUseRendererBackedInteractiveTerminal } from './codex-command-classification'

describe('shouldUseRendererBackedInteractiveTerminal', () => {
  it('recognizes codex and claude launched through env with value-taking flags and --', () => {
    expect(shouldUseRendererBackedInteractiveTerminal('env -C /tmp/work FOO=1 codex')).toBe(true)
    expect(
      shouldUseRendererBackedInteractiveTerminal('env --chdir /tmp/work codex exec "status"')
    ).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('env -P /usr/local/bin claude')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env -- FOO=1 codex')).toBe(true)
  })

  it('ignores Claude print/help tokens after -- or inside option values', () => {
    expect(shouldUseRendererBackedInteractiveTerminal('claude -- -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -- --help')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --system-prompt -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -p "summarize"')).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --help')).toBe(false)
  })
})
