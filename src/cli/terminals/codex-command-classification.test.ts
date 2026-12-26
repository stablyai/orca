import { describe, expect, it } from 'vitest'
import { shouldUseRendererBackedInteractiveTerminal } from './codex-command-classification'

describe('shouldUseRendererBackedInteractiveTerminal', () => {
  it('recognizes codex and claude launched through env with value-taking flags, signal flags, -S, and --', () => {
    expect(shouldUseRendererBackedInteractiveTerminal('env -C /tmp/work FOO=1 codex')).toBe(true)
    expect(
      shouldUseRendererBackedInteractiveTerminal('env --chdir /tmp/work codex exec "status"')
    ).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('env -P /usr/local/bin claude')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env -- FOO=1 codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --ignore-signal codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --block-signal codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --default-signal codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --ignore-signal=INT codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env -S codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --split-string codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env --split-string=codex')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('env -S "FOO=1 codex"')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal("env -S 'FOO=1 codex exec status'")).toBe(
      false
    )
  })

  it('handles Claude --, option values, optional resume operands, and quoted empty operands', () => {
    expect(shouldUseRendererBackedInteractiveTerminal('claude -- -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -- --help')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --system-prompt -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --name -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -n -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --allowed-tools -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --disallowed-tools -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --tools -p')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --resume sess-123')).toBe(true)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --resume -p "summarize"')).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -r -p "summarize"')).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('claude -r --help')).toBe(false)
    expect(
      shouldUseRendererBackedInteractiveTerminal('claude --system-prompt "" -p "summarize"')
    ).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal("claude --system-prompt '' --help")).toBe(
      false
    )
    expect(shouldUseRendererBackedInteractiveTerminal('claude -p "summarize"')).toBe(false)
    expect(shouldUseRendererBackedInteractiveTerminal('claude --help')).toBe(false)
  })
})
