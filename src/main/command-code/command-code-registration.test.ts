import { describe, expect, it } from 'vitest'
import { ACP_LAUNCH_SPECS, acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { STRUCTURED_AGENT_RUNTIME_METADATA } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  NATIVE_CHAT_AGENTS,
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { BOT_AGENTS } from '../../shared/bots/bot-record-schemas'
import { getNativeChatAgentProfile } from '../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { RESUMABLE_TUI_AGENTS } from '../../shared/agent-session/lifecycle/agent-session-resume'
import { getAgentResumeArgv } from '../../shared/agent-launch/startup/agent-resume-argv'

/** Every surface a chat-capable agent must register on; adding one to the spec alone is not enough. */
describe('Command Code registration', () => {
  it('is registered on every surface a native chat needs', () => {
    expect(ACP_LAUNCH_SPECS.some((spec) => spec.agent === 'command-code')).toBe(true)
    expect(
      STRUCTURED_AGENT_RUNTIME_METADATA.some(
        ({ definition }) => definition.agent === 'command-code'
      )
    ).toBe(true)
    expect(NATIVE_CHAT_AGENTS).toContain('command-code')
    expect(isNativeChatAgent('command-code')).toBe(true)
    expect(BOT_AGENTS).toContain('command-code')
    expect(RESUMABLE_TUI_AGENTS).toContain('command-code')
    expect(getNativeChatAgentProfile('command-code')?.skillPrefix).toBe('/')
  })

  it('opens its ACP server and maps the four chat permission modes', () => {
    const spec = acpLaunchSpecFor('command-code')
    expect(spec?.args({ fullAccess: false, pluginDirs: [] })).toEqual(['acp'])
    // Every mode the chat offers needs a session mode, or starting it in that mode throws.
    expect(spec?.permissionModeConfig?.values).toEqual({
      ask: 'default',
      'accept-edits': 'auto-accept',
      auto: 'dont-ask',
      'full-access': 'bypass'
    })
    expect(agentChatPermissionModes('command-code')?.modes).toEqual([
      'ask',
      'accept-edits',
      'auto',
      'full-access'
    ])
  })

  it('pins its account home and resumes by the session id its ACP reopens', async () => {
    const spec = acpLaunchSpecFor('command-code')
    await expect(
      spec?.account.resolve({ launchEnv: { HOME: '/home/someone' }, stateDirectory: '/state' })
    ).resolves.toEqual({ variable: 'HOME', path: '/home/someone/.commandcode' })
    expect(getAgentResumeArgv('command-code', { key: 'session_id', id: 'abc' })).toEqual([
      'command-code',
      '--resume',
      'abc'
    ])
  })
})
