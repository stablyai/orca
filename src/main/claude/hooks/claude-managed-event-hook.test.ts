import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getManagedEventHook, getPosixManagedEventHook } from './claude-managed-event-hook'
import { getManagedScript } from './hook-script'
import { CLAUDE_HOOK_SETTINGS, getManagedLifecycleHook } from './hook-settings'
import { CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS } from './claude-hook-decision-script'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

describe('Claude PreToolUse hook timeout', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  // Claude refuses the tool call when the entry times out, so it must outlast the script's wait for Orca.
  it('makes a Kairo hook inert in a Kairo session', () => {
    expect(getManagedScript('posix')).toContain('[ "${KAIRO_AGENT_HOOK:-}" = 1 ]')
  })

  it('requires the exact KAIRO_AGENT_HOOK value for the native Windows hook', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const nativeHookPath = 'C:\\Users\\u\\.kairo\\agent-hooks\\kairo-agent-hook.exe'
    const scriptPath = 'C:\\Users\\u\\.kairo\\agent-hooks\\kairo-claude-hook.cmd'

    const hook = getManagedLifecycleHook(scriptPath, CLAUDE_HOOK_SETTINGS, nativeHookPath)

    expect(hook.command).toBe(
      'if "%KAIRO_AGENT_HOOK%"=="1" ' + 'C:/Users/u/.kairo/agent-hooks/kairo-agent-hook.exe claude'
    )
    expect(hook.command).not.toContain('if defined KAIRO_AGENT_HOOK')
  })

  it('leaves at least 10 s past the POSIX script wait for Kairo to answer', () => {
    const scriptPath = '/home/u/.kairo/agent-hooks/kairo-claude-hook.sh'

    expect(getManagedEventHook('PreToolUse', scriptPath).timeout).toBeGreaterThanOrEqual(
      CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 10
    )
    expect(getPosixManagedEventHook('PreToolUse', scriptPath).timeout).toBeGreaterThanOrEqual(
      CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 10
    )
  })
})
