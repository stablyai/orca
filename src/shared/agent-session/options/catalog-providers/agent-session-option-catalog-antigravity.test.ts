import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../../agent-launch/startup/tui-agent-launch-command'

const LAUNCH = {
  agent: 'antigravity',
  cmdOverrides: {},
  platform: 'win32',
  shell: 'posix'
} as const
const SETTINGS = { model: 'claude-sonnet-4-6', effort: 'high' }

function command(
  agentArgs: string,
  sessionOptions: Record<string, string>,
  sessionOptionsOverrideAgentArgs: boolean
): string {
  const resolved = resolveAgentLaunchCommand({
    ...LAUNCH,
    agentArgs,
    sessionOptions,
    sessionOptionsOverrideAgentArgs
  })
  expect(resolved.ok).toBe(true)
  return resolved.ok ? resolved.command : ''
}

describe('Antigravity Go flags accept one dash like two', () => {
  it('yields a Settings model to an Arguments pin in either spelling (#57280)', () => {
    expect(command('--model gemini-3-pro', SETTINGS, false)).toBe("agy '--model' 'gemini-3-pro'")
    expect(command('-model gemini-3-pro', SETTINGS, false)).toBe("agy '-model' 'gemini-3-pro'")
    expect(command('-model=gemini-3-pro', SETTINGS, false)).toBe("agy '-model=gemini-3-pro'")
    expect(command('-effort low', SETTINGS, false)).toBe(
      "agy '--model' 'claude-sonnet-4-6' '-effort' 'low'"
    )
  })

  it('removes the same pin when session options override agent arguments', () => {
    const replaced = "agy '--model' 'claude-sonnet-4-6' '--effort' 'high'"
    expect(command('--model gemini-3-pro --effort low', SETTINGS, true)).toBe(replaced)
    expect(command('-model gemini-3-pro -effort low', SETTINGS, true)).toBe(replaced)
    expect(command('-model=gemini-3-pro', SETTINGS, true)).toBe(replaced)
  })
})
