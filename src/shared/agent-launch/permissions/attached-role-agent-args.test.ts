import { describe, expect, it } from 'vitest'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import { withAttachedRoleArgs } from './attached-role-agent-args'

function tokens(args: string | null): string[] {
  const parsed = tokenizeStartupCommand(args ?? '', 'posix')
  if (!parsed.ok) {
    throw new Error('unparsable')
  }
  return parsed.tokens
}

describe('withAttachedRoleArgs', () => {
  it('leaves a Codex reviewer nothing that loosens its read-only sandbox', () => {
    const args = withAttachedRoleArgs(
      `--dangerously-bypass-approvals-and-sandbox -m gpt-5 -c 'sandbox_mode="danger-full-access"' --config approval_policy=on-request -c model_reasoning_effort=high -p fast -s workspace-write --sandbox=danger-full-access -capproval_policy=never`,
      'codex',
      'reviewer',
      'posix'
    )
    expect(tokens(args)).toEqual([
      '-m',
      'gpt-5',
      '-c',
      'model_reasoning_effort=high',
      '--sandbox',
      'read-only',
      '--ask-for-approval',
      'never'
    ])
  })

  it("adds Claude's role rules beside its own settings, which stay as they are", () => {
    const own = '{"permissions":{"deny":["WebFetch"]}}'
    const t = tokens(
      withAttachedRoleArgs(`--model opus --settings '${own}'`, 'claude', 'reviewer', 'posix')
    )
    expect(t.slice(0, 4)).toEqual(['--model', 'opus', '--settings', own])
    const rules = t[4]
    expect(rules.startsWith('--disallowedTools=')).toBe(true)
    expect(rules).toContain('Edit')
    expect(rules).toContain('Bash(git commit:*)')
    expect(rules).toContain('Bash(git push:*)')
  })
})
