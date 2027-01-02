import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_CHAT_PERMISSION_MODES,
  LEGACY_AGENT_CHAT_PERMISSION_MODES,
  accessRank,
  isAgentChatPermissionMode,
  newChatPermissionMode,
  publishedLegacyChatPermissionMode,
  resolveNewChatPermissionForSettings
} from './agent-chat-permission-mode'
import {
  NATIVE_CHAT_AGENTS,
  agentChatPermissionModes,
  savableChatPermissionModes,
  savedChatPermissionMode
} from './agent-chat-permission-support'
import { setAgentFullAccessPolicy } from './agent-full-access-policy'
import { chatPermissionHostVerdict } from './agent-chat-permission-host-support'

afterEach(() => setAgentFullAccessPolicy(() => false))

describe('permission mode contract', () => {
  it("accepts Don't ask and ranks it below Ask", () => {
    expect(isAgentChatPermissionMode('dont-ask')).toBe(true)
    expect(accessRank('dont-ask')).toBe(0)
    expect(accessRank('dont-ask')).toBeLessThan(accessRank('ask'))
    expect(AGENT_CHAT_PERMISSION_MODES.map(accessRank)).toEqual([0, 1, 2, 3, 4])
    expect(LEGACY_AGENT_CHAT_PERMISSION_MODES).toEqual([
      'ask',
      'accept-edits',
      'auto',
      'full-access'
    ])
  })

  it("offers Don't ask only for Claude, never for Claude-like or other agents", () => {
    expect(agentChatPermissionModes('claude')?.modes).toEqual([...AGENT_CHAT_PERMISSION_MODES])
    for (const agent of NATIVE_CHAT_AGENTS) {
      if (agent === 'claude') {
        continue
      }
      expect(agentChatPermissionModes(agent)?.modes.includes('dont-ask') ?? false, agent).toBe(
        false
      )
    }
    for (const agent of ['antigravity', 'qwen-code', 'devin', 'codebuddy'] as const) {
      expect(agentChatPermissionModes(agent)?.modes.includes('dont-ask') ?? false, agent).toBe(
        false
      )
    }
  })

  it("keeps Don't ask for Claude and falls back to Ask when another agent is configured with it", () => {
    expect(savedChatPermissionMode(agentChatPermissionModes('claude')!, 'dont-ask')).toBe(
      'dont-ask'
    )
    expect(savedChatPermissionMode(agentChatPermissionModes('codex')!, 'dont-ask')).toBe('ask')
    expect(newChatPermissionMode('claude', 'dont-ask')).toBe('dont-ask')
    expect(newChatPermissionMode('codex', 'dont-ask')).toBe('ask')
    expect(
      resolveNewChatPermissionForSettings('claude', { agentPermissionDefault: 'dont-ask' })
    ).toEqual({ choice: 'dont-ask', fellBackFrom: null })
    expect(
      resolveNewChatPermissionForSettings('codex', { agentPermissionDefault: 'dont-ask' })
    ).toEqual({ choice: 'ask', fellBackFrom: 'dont-ask' })
  })

  it("keeps Don't ask when the team blocks Full access, and removes only Full access", () => {
    setAgentFullAccessPolicy(() => true)
    expect(agentChatPermissionModes('claude')?.modes).toEqual([
      'dont-ask',
      'ask',
      'accept-edits',
      'auto'
    ])
    expect(savableChatPermissionModes('claude')?.modes).toContain('full-access')
  })
})

describe('publishedLegacyChatPermissionMode', () => {
  it("publishes Don't ask as Ask so older clients never receive an unknown mode", () => {
    expect(publishedLegacyChatPermissionMode({ agentPermissionDefault: 'dont-ask' })).toBe('ask')
    expect(publishedLegacyChatPermissionMode({ nativeChatPermissionMode: 'dont-ask' })).toBe('ask')
    expect(
      publishedLegacyChatPermissionMode({
        agentPermissionDefault: 'own',
        nativeChatPermissionMode: 'dont-ask'
      })
    ).toBe('ask')
  })

  it('publishes the four legacy modes unchanged', () => {
    for (const mode of LEGACY_AGENT_CHAT_PERMISSION_MODES) {
      expect(publishedLegacyChatPermissionMode({ agentPermissionDefault: mode })).toBe(mode)
      expect(publishedLegacyChatPermissionMode({ nativeChatPermissionMode: mode })).toBe(mode)
    }
    expect(publishedLegacyChatPermissionMode({})).toBe('ask')
  })
})

describe('legacy host permission verdict', () => {
  it("refuses a host that would ask or bypass instead of denying unlisted tools for Don't ask", () => {
    for (const legacyMode of ['ask', 'full-access'] as const) {
      expect(
        chatPermissionHostVerdict({
          agent: 'claude',
          hostAppliesModes: false,
          legacyMode,
          requested: 'dont-ask'
        })
      ).toEqual({ kind: 'refused', hostMode: legacyMode })
    }
    expect(
      chatPermissionHostVerdict({
        agent: 'claude',
        hostAppliesModes: true,
        legacyMode: 'ask',
        requested: 'dont-ask'
      })
    ).toEqual({ kind: 'allowed' })
  })
})
