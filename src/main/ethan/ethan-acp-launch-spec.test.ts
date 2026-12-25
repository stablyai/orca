import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { acpLaunchInstructions } from '../acp/launch/acp-instructions'
import { acpSessionOpenFields } from '../acp/launch/acp-session-meta'
import { parseResumeInvocations } from '../ai-vault/structured-sessions/resume-invocations'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import {
  ETHAN_LAUNCH_SPEC,
  ethanInstallDirectories,
  ethanTakesSystemPrompt
} from './ethan-acp-launch-spec'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { TUI_AGENT_CONFIG } from '../../shared/agent-launch/catalog/tui-agent-config'
import { isBotAgent } from '../../shared/bot-types'

describe('ETHAN_LAUNCH_SPEC', () => {
  it('registers ethan independently as a chat and bot agent without occupying pi', () => {
    expect(acpLaunchSpecFor('ethan')).toBe(ETHAN_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('ethan')
    expect(isNativeChatAgent('ethan')).toBe(true)
    expect(isBotAgent('ethan')).toBe(true)
    expect(agentChatPermissionModes('ethan')?.modes).toEqual(['ask', 'full-access'])

    expect(ETHAN_LAUNCH_SPEC.command).toBe('ethan')
    expect(
      ETHAN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], additionalDirs: [] })
    ).toEqual(['acp'])
    expect(TUI_AGENT_CONFIG.ethan).toMatchObject({
      detectCmd: 'ethan',
      launchCmd: 'ethan',
      expectedProcess: 'ethan',
      promptInjectionMode: 'stdin-after-start'
    })

    expect(acpLaunchSpecFor('pi')).toBeNull()
    expect(TUI_AGENT_CONFIG.pi.detectCmd).toBe('pi')
    expect(TUI_AGENT_CONFIG.pi.promptInjectionMode).toBe('argv')
    expect(isNativeChatAgent('pi')).toBe(true)
    expect(isBotAgent('pi')).toBe(true)
  })

  it('declares no ACP model listing and honors ETHAN_DATA_DIR account homes', async () => {
    expect(ETHAN_LAUNCH_SPEC.modelDiscovery.kind).toBe('unavailable')
    expect(
      ETHAN_LAUNCH_SPEC.account.environment({ variable: 'ETHAN_DATA_DIR', path: '/tmp/e' }, {})
    ).toEqual({
      ETHAN_DATA_DIR: '/tmp/e'
    })
    expect(ETHAN_LAUNCH_SPEC.installDirectories({ env: {}, homePath: '/home/u' })).toEqual(
      ethanInstallDirectories('/home/u')
    )
    const home = await ETHAN_LAUNCH_SPEC.account.resolve({
      launchEnv: { ETHAN_DATA_DIR: '/custom/ethan-home' },
      stateDirectory: '/tmp/state'
    })
    expect(home).toEqual({ variable: 'ETHAN_DATA_DIR', path: '/custom/ethan-home' })
  })

  it('delivers standing instructions via orca.systemPrompt.append on new and reopen and checks host support', async () => {
    const delivered = await acpLaunchInstructions(ETHAN_LAUNCH_SPEC, '/tmp/orca-data', {
      sessionId: 's1',
      text: 'Be Scout.',
      env: {},
      cwd: '/work'
    })
    expect(delivered?.sessionMeta).toEqual({
      orca: { systemPrompt: { append: 'Be Scout.' } }
    })
    expect(delivered?.resumeSessionMeta).toEqual(delivered?.sessionMeta)
    expect(delivered?.takesSessionMeta).toBe(ethanTakesSystemPrompt)

    const capable: Parameters<typeof ethanTakesSystemPrompt>[0] = {
      protocolVersion: 1,
      agentCapabilities: { _meta: { orca: { systemPrompt: { append: true } } } }
    }
    const legacy: Parameters<typeof ethanTakesSystemPrompt>[0] = {
      protocolVersion: 1,
      agentCapabilities: {}
    }
    expect(ethanTakesSystemPrompt(capable)).toBe(true)
    expect(ethanTakesSystemPrompt(legacy)).toBe(false)

    const launch = { spec: ETHAN_LAUNCH_SPEC, ...delivered! }
    expect(
      acpSessionOpenFields(launch, undefined, !ethanTakesSystemPrompt(capable), true)._meta
    ).toEqual({
      orca: { systemPrompt: { append: 'Be Scout.' } }
    })
    expect(acpSessionOpenFields(launch, undefined, !ethanTakesSystemPrompt(legacy), false)).toEqual(
      {}
    )
  })

  it('matches ethan resume commands in session history guards', () => {
    const invocations = parseResumeInvocations('ethan --resume sess-1')
    expect(invocations).toHaveLength(1)
    expect(invocations[0]).toMatchObject({ provider: 'ethan', target: 'sess-1' })
    expect(parseResumeInvocations('ethan acp')).toEqual([])
  })
})
