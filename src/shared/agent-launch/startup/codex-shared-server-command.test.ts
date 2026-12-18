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

  it('treats tokens after -- as positional prompt text rather than subcommands or flags', () => {
    expect(codexCommandLineJoinsSharedServer('codex -- review this PR')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 -- update the README')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex --yolo -- help me debug this')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex -- fix the -p flag')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex -- check --no-daemon and --config')).toBe(true)
    expect(codexCommandLineJoinsSharedServer('codex -- "apply"')).toBe(true)
  })

  it('still rejects embedded flags and non-TUI subcommands placed before --', () => {
    expect(codexCommandLineJoinsSharedServer('codex --no-daemon -- review this PR')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -c model=o3 -- update the docs')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex exec -- fix the -p flag')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex review -- --uncommitted')).toBe(false)
  })

  it('still sees flags after a -- that ps may have flattened out of a quoted value or prompt', () => {
    expect(codexCommandLineJoinsSharedServer('codex -C /tmp/x -- copy --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex fix it -- now --no-daemon')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 -- check -p work')).toBe(false)
    expect(codexCommandLineJoinsSharedServer('codex -m gpt-5 -- review this PR')).toBe(true)
  })
})
