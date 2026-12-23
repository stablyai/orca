import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import {
  parseResumeInvocations,
  resumesOwnedSession
} from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import type { StructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import {
  agentSessionInstallCommand,
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  parseQoderModelListing,
  QODER_CN_LAUNCH_SPEC,
  qoderInstallDirectories
} from './qoder-acp-launch-spec'

describe('parseQoderModelListing', () => {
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

    expect(parseQoderModelListing(stdout)).toEqual([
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
    expect(parseQoderModelListing('MODEL\nAuto\nQwen4-Max\n')).toEqual([
      { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false },
      { id: 'Qwen4-Max', label: 'Qwen4-Max', isDefault: false, efforts: [], effortsKnown: false }
    ])
    expect(parseQoderModelListing('')).toEqual([])
    expect(parseQoderModelListing('MODEL\nWarning: no models available.\n')).toEqual([])
  })
})

describe('Qoder ACP launch specs', () => {
  it('keeps international and China ACP accounts and history separate', async () => {
    const international = acpLaunchSpecFor('qoder')!
    const launchEnv = { QODER_CONFIG_DIR: '/global', QODERCN_CONFIG_DIR: '/cn' }
    const context = { launchEnv, stateDirectory: '/state' }
    const home = await international.account.resolve(context)
    const cnHome = await QODER_CN_LAUNCH_SPEC.account.resolve(context)
    expect(home).toEqual({ variable: 'QODER_CONFIG_DIR', path: '/global' })
    expect(cnHome).toEqual({ variable: 'QODERCN_CONFIG_DIR', path: '/cn' })
    expect(() => international.account.environment(cnHome, {})).toThrow('QODER_CONFIG_DIR')
    expect(() => QODER_CN_LAUNCH_SPEC.account.environment(home, {})).toThrow('QODERCN_CONFIG_DIR')
    expect(
      international.modelConfigFiles?.({
        env: { QODERCN_CONFIG_DIR: '/cn' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/home/u', '.qoder', 'settings.json')])
    expect(
      international.modelConfigFiles?.({
        env: { QODER_CLI_HOME: '/alt', QODERCN_CLI_HOME: '/cn' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/alt', '.qoder', 'settings.json')])
    expect(international.sessionHistory.rowAgents).toEqual(['qoder'])
    expect(QODER_CN_LAUNCH_SPEC.sessionHistory.rowAgents).toEqual([])
    expect(parseResumeInvocations('qodercli --resume sess-1')).toMatchObject([
      { provider: 'qoder', target: 'sess-1' }
    ])
  })

  it('uses cross-platform install directories, QODERCN_CONFIG_DIR config files, and sign-in/install commands', () => {
    expect(qoderInstallDirectories('qoder-cn', '/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder-cn/bin',
      '/home/u/.qoder-cn/entry'
    ])
    expect(qoderInstallDirectories('qoder-cn', 'C:\\Users\\u', 'win32')).toEqual([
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

    expect(resumesOwnedSession(parseResumeInvocations('qodercli -r sess-1')[0]!, owned)).toBe(false)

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
