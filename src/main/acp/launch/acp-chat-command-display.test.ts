import { describe, expect, it } from 'vitest'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL_BY_AGENT } from '../../../shared/agent-launch/catalog/acp-chat-command-display'
import { ACP_LAUNCH_SPECS } from './acp-launch-registry'

describe('ACP chat command display', () => {
  it('covers exactly the specs that ignore the terminal Command setting', () => {
    const ignoring = ACP_LAUNCH_SPECS.filter((spec) => spec.ignoreAgentCommandSetting)
    expect(ignoring.map((spec) => spec.agent).sort()).toEqual(['antigravity', 'dsh', 'kiro'])
    expect([...ACP_CHAT_COMMAND_IGNORING_TERMINAL_BY_AGENT.keys()].sort()).toEqual([
      'antigravity',
      'dsh',
      'kiro'
    ])
    for (const spec of ignoring) {
      const launched = [spec.command, ...spec.args({ fullAccess: false, pluginDirs: [] })]
      expect(ACP_CHAT_COMMAND_IGNORING_TERMINAL_BY_AGENT.get(spec.agent)).toBe(launched.join(' '))
    }
  })
})
