import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import {
  parseResumeInvocations,
  resumesOwnedSession
} from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import type { StructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentSessionInstallCommand,
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { BOT_AGENTS } from '../../shared/bots/bot-record-schemas'
import { QODER_LAUNCH_SPEC, qoderInstallDirectories } from './qoder-acp-launch-spec'

describe('QODER_LAUNCH_SPEC', () => {
  it('registers qoder as a structured ACP chat agent bots can run', () => {
    expect(acpLaunchSpecFor('qoder')).toBe(QODER_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('qoder')
    expect(structuredAgentRuntimeMetadata('qoder')?.definition.agent).toBe('qoder')
    expect(isNativeChatAgent('qoder')).toBe(true)
    expect(agentChatPermissionModes('qoder')?.modes).toEqual(['ask', 'full-access'])
    expect(BOT_AGENTS).toContain('qoder')
    expect(QODER_LAUNCH_SPEC.command).toBe('qodercli')
    expect(QODER_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  })

  it('uses cross-platform install directories, QODER_CONFIG_DIR config files, and sign-in/install commands', () => {
    expect(qoderInstallDirectories('/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder/bin',
      '/home/u/.qoder/entry'
    ])
    expect(qoderInstallDirectories('C:\\Users\\u', 'win32')).toEqual([
      'C:\\Users\\u\\.qoder\\bin\\qodercli',
      'C:\\Users\\u\\.qoder\\bin',
      'C:\\Users\\u\\.qoder\\entry'
    ])

    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: {},
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/home/u', '.qoder', 'settings.json')])
    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODER_CONFIG_DIR: '/custom/qoder' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/custom/qoder', 'settings.json')])
    expect(QODER_LAUNCH_SPEC.modelDiscovery).toMatchObject({
      kind: 'command',
      args: ['--list-models']
    })

    expect(agentSessionSetupFor('qoder')?.loginCommand).toEqual(['qodercli'])
    expect(QODER_LAUNCH_SPEC.loginCommand).toEqual(['qodercli'])
    expect(agentSessionSignInCommand('qoder', { remote: false })).toBe('qodercli')
    expect(agentSessionInstallCommand('qoder', 'linux')).toBe(
      'curl -fsSL https://qoder.com/install | bash'
    )
    expect(agentSessionInstallCommand('qoder', 'win32')).toContain('https://qoder.com/install.ps1')
  })

  it('guards terminal resume invocations for owned qoder sessions', () => {
    const owned: StructuredProviderSessionOwnership = {
      sessionId: 'chat-1',
      workspaceId: 'wt-1',
      provider: 'qoder',
      providerSessionId: 'sess-1',
      wslDistro: null,
      ownerObservation: {
        claimStatus: 'released',
        handoffStage: null,
        handoffOperationId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        provenHandleLinkId: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        deathEvidence: null,
        unreconciled: false
      },
      role: 'head',
      key: {
        family: 'qoder',
        id: 'sess-1',
        home: { variable: 'QODER_CONFIG_DIR', path: '/home/u/.qoder' }
      }
    }

    const targeted = parseResumeInvocations('qodercli --resume sess-1')
    expect(targeted).toHaveLength(1)
    expect(targeted[0]).toMatchObject({ provider: 'qoder', target: 'sess-1' })
    expect(resumesOwnedSession(targeted[0]!, owned)).toBe(true)

    const other = parseResumeInvocations('qodercli -r sess-2')
    expect(other).toHaveLength(1)
    expect(resumesOwnedSession(other[0]!, owned)).toBe(false)

    const targetless = parseResumeInvocations('qodercli --continue')
    expect(targetless).toHaveLength(1)
    expect(targetless[0]).toMatchObject({ provider: 'qoder', target: null })
    expect(resumesOwnedSession(targetless[0]!, owned)).toBe(true)

    expect(parseResumeInvocations('qodercli --acp')).toEqual([])
  })
})
