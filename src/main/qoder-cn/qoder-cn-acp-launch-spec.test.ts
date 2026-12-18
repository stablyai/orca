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
import {
  parseQoderCnModelListing,
  QODER_CN_LAUNCH_SPEC,
  qoderCnInstallDirectories
} from './qoder-cn-acp-launch-spec'

describe('parseQoderCnModelListing', () => {
  it('parses plain and parenthesized model lines, strips ANSI/headers, deduplicates, and drops invalid rows', () => {
    const stdout = [
      '\u001b[1mMODEL\u001b[0m',
      '---',
      '  Auto (auto)  ',
      'Qwen4-Max (qwen4-max)',
      'Duplicate (qwen4-max)',
      'DeepSeek-V4-Pro',
      'Truncated (some-overlong-model-name-truncated…)',
      'Unknown option (--list-models)',
      'Warning: sign in to list models.',
      'Error:',
      ''
    ].join('\r\n')

    expect(parseQoderCnModelListing(stdout)).toEqual([
      {
        id: 'auto',
        label: 'Auto',
        isDefault: true,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'qwen4-max',
        label: 'Qwen4-Max',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      },
      {
        id: 'DeepSeek-V4-Pro',
        label: 'DeepSeek-V4-Pro',
        isDefault: false,
        efforts: [],
        effortsKnown: false
      }
    ])
  })

  it('marks bare Auto as default and returns an empty list for empty or warning-only output', () => {
    expect(parseQoderCnModelListing('MODEL\nAuto\nQwen4-Max\n')).toEqual([
      { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false },
      { id: 'Qwen4-Max', label: 'Qwen4-Max', isDefault: false, efforts: [], effortsKnown: false }
    ])
    expect(parseQoderCnModelListing('')).toEqual([])
    expect(parseQoderCnModelListing('MODEL\nWarning: no models available.\n')).toEqual([])
  })
})

describe('QODER_CN_LAUNCH_SPEC', () => {
  it('registers qoder-cn as a structured ACP chat agent separate from international qoder', () => {
    expect(acpLaunchSpecFor('qoder-cn')).toBe(QODER_CN_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('qoder-cn')
    expect(structuredAgentRuntimeMetadata('qoder-cn')?.definition.agent).toBe('qoder-cn')
    expect(isNativeChatAgent('qoder-cn')).toBe(true)
    expect(agentChatPermissionModes('qoder-cn')?.modes).toEqual(['ask', 'full-access'])

    expect(acpLaunchSpecFor('qoder')).not.toBe(QODER_CN_LAUNCH_SPEC)
    expect(acpLaunchSpecFor('qoder')?.account.pin).toEqual({
      accountHomeVariable: 'QODER_CONFIG_DIR'
    })
    expect(QODER_CN_LAUNCH_SPEC.account.pin).toEqual({
      accountHomeVariable: 'QODERCN_CONFIG_DIR'
    })
  })

  it('uses cross-platform install directories, QODERCN_CONFIG_DIR config files, and sign-in/install commands', () => {
    expect(qoderCnInstallDirectories('/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder-cn/bin',
      '/home/u/.qoder-cn/entry'
    ])
    expect(qoderCnInstallDirectories('C:\\Users\\u', 'win32')).toEqual([
      'C:\\Users\\u\\.qoder-cn\\bin\\qoderclicn',
      'C:\\Users\\u\\.qoder-cn\\bin',
      'C:\\Users\\u\\.qoder-cn\\entry'
    ])

    expect(
      QODER_CN_LAUNCH_SPEC.modelConfigFiles?.({
        env: {},
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/home/u', '.qoder-cn', 'settings.json')])
    expect(
      QODER_CN_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODERCN_CONFIG_DIR: '/custom/qoder-cn' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/custom/qoder-cn', 'settings.json')])

    expect(agentSessionSetupFor('qoder-cn')?.loginCommand).toEqual(['qoderclicn'])
    expect(QODER_CN_LAUNCH_SPEC.loginCommand).toEqual(['qoderclicn'])
    expect(agentSessionSignInCommand('qoder-cn', { remote: false })).toBe('qoderclicn')
    expect(agentSessionInstallCommand('qoder-cn', 'linux')).toBe(
      'curl -fsSL https://qoder.com.cn/install | bash'
    )
    expect(agentSessionInstallCommand('qoder-cn', 'win32')).toContain(
      'https://qoder.com.cn/install.ps1'
    )
  })

  it('guards terminal resume invocations for owned qoder-cn sessions', () => {
    const owned: StructuredProviderSessionOwnership = {
      sessionId: 'chat-1',
      workspaceId: 'wt-1',
      provider: 'qoder-cn',
      providerSessionId: 'sess-1',
      wslDistro: null,
      leaseNeverAcquired: false,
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
        family: 'qoder-cn',
        id: 'sess-1',
        home: { variable: 'QODERCN_CONFIG_DIR', path: '/home/u/.qoder-cn' }
      }
    }

    const targeted = parseResumeInvocations('qoderclicn --resume sess-1')
    expect(targeted).toHaveLength(1)
    expect(targeted[0]).toMatchObject({ provider: 'qoder-cn', target: 'sess-1' })
    expect(resumesOwnedSession(targeted[0]!, owned)).toBe(true)

    const other = parseResumeInvocations('qoderclicn -r sess-2')
    expect(other).toHaveLength(1)
    expect(resumesOwnedSession(other[0]!, owned)).toBe(false)

    const targetless = parseResumeInvocations('qoderclicn --continue')
    expect(targetless).toHaveLength(1)
    expect(targetless[0]).toMatchObject({ provider: 'qoder-cn', target: null })
    expect(resumesOwnedSession(targetless[0]!, owned)).toBe(true)

    expect(parseResumeInvocations('qoderclicn --acp')).toEqual([])
  })
})
