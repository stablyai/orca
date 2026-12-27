import { describe, expect, it } from 'vitest'
import { codexCommandLineJoinsSharedServer } from './codex-shared-server-command'

describe('codexCommandLineJoinsSharedServer', () => {
  it('recognizes bare and flag-configured interactive codex TUI launches', () => {
    expect(codexCommandLineJoinsSharedServer('codex')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('/usr/local/bin/codex -m gpt-5')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex --yolo fix the tests')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex resume 019c-session')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex fork 019c-session')).toBe(true)
  })

  it('rejects non-codex commands, embedded flags, and non-TUI subcommands', () => {
    expect(codexCommandLineJoinsSharedServer('claude --model sonnet')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -c model=o3')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -pwork')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex resume --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex exec "run tests"')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 review')).toBe(false)
  })

  it('still sees flags after a -- that ps may have flattened out of a quoted value or prompt', () => {
    expect(codexCommandLineJoinsSharedServer('codex -C /tmp/x -- copy --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex fix it -- now --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 -- check -p work')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 -- review this PR')).toBe(true)
  })
})
