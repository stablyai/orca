import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getInstalledManagedEventHookForms,
  getManagedEventHook,
  getPosixManagedEventHook
} from './claude-managed-event-hook'
import { CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS } from './claude-hook-decision-script'
import { CLAUDE_HOOK_SETTINGS } from './hook-settings'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

describe('Claude PreToolUse hook timeout', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  // Claude refuses the tool call when the entry times out, so it must outlast the script's wait for Orca.
  it('leaves at least 10 s past the POSIX script wait for Orca to answer', () => {
    const scriptPath = '/home/u/.orca/agent-hooks/claude-hook.sh'

    expect(getManagedEventHook('PreToolUse', scriptPath).timeout).toBeGreaterThanOrEqual(
      CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 10
    )
    expect(getPosixManagedEventHook('PreToolUse', scriptPath).timeout).toBeGreaterThanOrEqual(
      CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 10
    )
  })
})

describe('Windows Claude exec-form hook (#56781)', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  const scriptPath = 'C:\\Users\\u\\.orca\\agent-hooks\\claude-hook.cmd'
  const exePath = 'C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe'

  it('launches the exe directly instead of through cmd.exe', () => {
    const hook = getManagedEventHook('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
      execForm: true
    })

    expect(hook).toMatchObject({ command: exePath, args: ['claude', scriptPath] })
  })

  it('still counts an earlier cmd.exe-wrapped entry as installed until it is rewritten', () => {
    const guarded = getManagedEventHook('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
      execForm: true,
      cmdGuard: true
    })

    expect(guarded.command).toMatch(/\\cmd\.exe$/i)
    expect(
      getInstalledManagedEventHookForms('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath)
    ).toContainEqual(guarded)
  })
})
