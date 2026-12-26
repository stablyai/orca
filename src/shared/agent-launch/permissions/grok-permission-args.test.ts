import { describe, expect, it } from 'vitest'
import { agentChatPermissionModes } from './agent-chat-permission-support'
import { agentPermissionArgsForLaunch } from './agent-permission-args'
import { applyAgentPermissionMode, AUTO_TUI_AGENT_ARGS } from './tui-agent-permissions'

describe('Grok Auto-review permissions', () => {
  it('uses --permission-mode auto and leaves user-specified permission flags alone', () => {
    expect(AUTO_TUI_AGENT_ARGS.grok).toBe('--permission-mode auto')
    expect(agentPermissionArgsForLaunch('grok', 'auto', '')).toBe('--permission-mode auto')
    expect(agentPermissionArgsForLaunch('grok', 'auto', '--always-approve')).toBeNull()
    expect(agentPermissionArgsForLaunch('grok', 'auto', '--permission-mode default')).toBeNull()
    expect(agentPermissionArgsForLaunch('grok', 'full-access', '')).toBe(
      '--permission-mode bypassPermissions'
    )
  })

  it('exposes Approve for me in Grok chats and global permission settings', () => {
    expect(agentChatPermissionModes('grok')?.modes).toEqual(['ask', 'auto', 'full-access'])
    expect(
      applyAgentPermissionMode({ mode: 'auto', agent: 'grok', agentDefaultArgs: {} })
        .agentDefaultArgs.grok
    ).toBe('--permission-mode auto')
  })
})
