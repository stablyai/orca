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
import { BOT_AGENTS } from '../../shared/bots/bot-agents'
import { parseQoderModelListing } from './qoder-model-listing'
import { QODER_LAUNCH_SPEC, qoderInstallDirectories } from './qoder-acp-launch-spec'

// `qodercli --list-models` prints a MODEL header and one bare display name per model.
const LISTING = [
  'MODEL',
  'Auto',
  'Ultimate',
  'Fast',
  'Efficient',
  'Qwen4-Max',
  'Qwen3.8-Max',
  'Qwen3.8-Flash',
  'MiniMax-M4',
  'Step-5',
  'Kimi-K3.1-Pro',
  'Kimi-K2.8-Preview',
  'GLM-5.4',
  'GLM-5.3',
  'GLM-5.3-Flash',
  'DeepSeek-V4-Pro',
  'DeepSeek-Flash',
  'MiniMax-M3.1-Flash'
].join('\n')

describe('parseQoderModelListing on qodercli output', () => {
  it('reads every bare display name and marks Auto as the default', () => {
    const models = parseQoderModelListing(LISTING)
    expect(models).toHaveLength(17)
    expect(models[0]).toEqual({
      id: 'Auto',
      label: 'Auto',
      isDefault: true,
      efforts: [],
      effortsKnown: false
    })
    expect(models.map((model) => model.id)).toContain('MiniMax-M3.1-Flash')
    expect(models.every((model) => model.id === model.label)).toBe(true)
  })

  it('drops headers, rules and prose, and keeps a parenthesized key as the id', () => {
    expect(parseQoderModelListing('\u001b[1mMODEL\u001b[0m\n---\nAuto (auto)\n')).toEqual([
      { id: 'auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false }
    ])
    expect(parseQoderModelListing('MODEL\nWarning: sign in to list models.\n')).toEqual([])
    expect(parseQoderModelListing('')).toEqual([])
  })
})

describe('QODER_LAUNCH_SPEC', () => {
  it('registers qoder as a structured ACP chat agent a bot can run on', () => {
    expect(acpLaunchSpecFor('qoder')).toBe(QODER_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('qoder')
    expect(structuredAgentRuntimeMetadata('qoder')?.definition.agent).toBe('qoder')
    expect(isNativeChatAgent('qoder')).toBe(true)
    expect(agentChatPermissionModes('qoder')?.modes).toEqual(['ask', 'full-access'])
    expect(BOT_AGENTS).toContain('qoder')
  })

  it('leaves authentication, MCP commands and resume to the CLI defaults', () => {
    // `authenticate` never answers, so an auth method would hang every signed-out launch.
    expect(QODER_LAUNCH_SPEC.authMethod).toBeUndefined()
    expect(QODER_LAUNCH_SPEC.authMethodBeforeSession).toBeUndefined()
    // Its ACP server connects a relative stdio MCP command, and session/resume is project-scoped.
    expect(QODER_LAUNCH_SPEC.absoluteMcpCommands).toBeUndefined()
    expect(QODER_LAUNCH_SPEC.resumePreference).toBeUndefined()
    expect(QODER_LAUNCH_SPEC.transcriptImport).toBeNull()
    expect(QODER_LAUNCH_SPEC.command).toBe('qodercli')
    expect(QODER_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
  })

  it('uses cross-platform install directories, QODER_CONFIG_DIR config files, and sign-in/install commands', () => {
    expect(qoderInstallDirectories('/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder/bin',
      '/home/u/.qoder/bin/qodercli',
      '/home/u/.qoder/entry'
    ])
    expect(qoderInstallDirectories('C:\\Users\\u', 'win32')).toEqual([
      'C:\\Users\\u\\.qoder\\bin\\qodercli',
      'C:\\Users\\u\\.qoder\\bin',
      'C:\\Users\\u\\.qoder\\entry'
    ])

    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({ env: {}, homePath: '/home/u', directory: '/work' })
    ).toEqual([join('/home/u', '.qoder', 'settings.json')])
    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODER_CONFIG_DIR: '/custom/qoder' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/custom/qoder', 'settings.json')])

    expect(agentSessionSetupFor('qoder')?.loginCommand).toEqual(['qodercli', 'login'])
    expect(QODER_LAUNCH_SPEC.loginCommand).toEqual(['qodercli', 'login'])
    expect(agentSessionSignInCommand('qoder', { remote: false })).toBe('qodercli login')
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
