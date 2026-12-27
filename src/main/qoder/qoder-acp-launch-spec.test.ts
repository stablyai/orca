import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import {
  historyRowOwners,
  resumesOwnedSession
} from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import { parseResumeInvocations } from '../ai-vault/structured-sessions/resume-invocations'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { agentModelCatalogEntry } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { matchListedModel } from '../native-chat/agent-model-catalog/listed-model-match'
import type { StructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { canChatAgentGenerateName } from '../native-chat/conversation-naming/structured-chat-automatic-generation'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  agentSessionInstallCommand,
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { BOT_AGENTS } from '#shared/bots/core/bot-agents'
import { BOT_AGENTS_LISTING_LINKED_SKILLS } from '#shared/bots/skills/bot-skill-projects'
import {
  parseQoderModelListing,
  QODER_LAUNCH_SPEC,
  qoderInstallDirectories
} from './qoder-acp-launch-spec'

describe('QODER_LAUNCH_SPEC', () => {
  it('registers international qoder across ACP chat, bots, permissions, naming, and model matching', () => {
    expect(acpLaunchSpecFor('qoder')).toBe(QODER_LAUNCH_SPEC)
    expect(QODER_LAUNCH_SPEC.command).toBe('qodercli')
    expect(QODER_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])
    expect(QODER_LAUNCH_SPEC.dialect).toBe(QODER_ACP_DIALECT)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('qoder')
    expect(structuredAgentRuntimeMetadata('qoder')?.definition.agent).toBe('qoder')
    expect(isNativeChatAgent('qoder')).toBe(true)
    expect(agentChatPermissionModes('qoder')?.modes).toEqual(['ask', 'full-access'])
    expect(BOT_AGENTS).toContain('qoder')
    expect(BOT_AGENTS_LISTING_LINKED_SKILLS).toContain('qoder')
    expect(canChatAgentGenerateName('qoder', { antigravityChatNaming: true })).toBe(false)

    const listed = [
      { id: 'auto', label: 'Auto (default)', isDefault: true, efforts: [] },
      { id: 'minimax-m4', label: 'MiniMax-M4', isDefault: false, efforts: [] }
    ]
    expect(matchListedModel('qoder', 'MiniMax-M4', listed)?.row.id).toBe('minimax-m4')
    expect(matchListedModel('qoder', 'Auto', listed)?.row.id).toBe('auto')
    expect(QODER_ACP_DIALECT.listedSelection?.({ model: 'MiniMax-M4' }, listed)).toEqual({
      model: 'minimax-m4'
    })
    const mergedCatalog = agentModelCatalogEntry(
      'qoder',
      'fp',
      {
        models: parseQoderModelListing('MODEL\nAuto\nMiniMax-M4\n'),
        origin: 'probe',
        at: 100
      },
      {
        models: [
          {
            id: 'auto',
            label: 'Auto (default)',
            isDefault: true,
            efforts: [{ value: 'medium', label: 'Medium' }]
          },
          {
            id: 'minimax-m4',
            label: 'MiniMax-M4',
            isDefault: false,
            efforts: [{ value: 'high', label: 'High' }]
          }
        ],
        origin: 'live-session',
        at: 90
      },
      null
    )
    expect(mergedCatalog?.models.map(({ id, efforts }) => [id, efforts.length])).toEqual([
      ['auto', 1],
      ['minimax-m4', 1]
    ])
    expect(parseQoderModelListing('MODEL\nAuto\nUltimate\n')).toEqual([
      { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false },
      { id: 'Ultimate', label: 'Ultimate', isDefault: false, efforts: [], effortsKnown: false }
    ])
  })

  it('resolves clipped custom model IDs from ~/.qoder/settings.json', () => {
    const settingsPath = join('/home/u', '.qoder', 'settings.json')
    const settings = Buffer.from(
      JSON.stringify({
        providers: {
          'qoder-custom-alpha': {
            models: [
              { model: 'flash', displayName: 'Auto' },
              { model: 'large-a', displayName: 'Large' },
              { model: 'large-b', displayName: 'Large ' }
            ]
          }
        }
      })
    )
    const listing = 'Auto (qoder-custom-alp…)\nAuto\nLarge (qoder-custom-alpha/large-…)'
    expect(QODER_LAUNCH_SPEC.modelDiscovery.kind).toBe('command')
    if (QODER_LAUNCH_SPEC.modelDiscovery.kind !== 'command') {
      return
    }
    const parsed = QODER_LAUNCH_SPEC.modelDiscovery.parse(listing, {
      env: {},
      homePath: '/home/u',
      directory: '/work',
      configFiles: new Map([[settingsPath, settings]])
    })
    expect(parsed.map(({ id, isDefault }) => [id, isDefault])).toEqual([
      ['qoder-custom-alpha/flash', false],
      ['Auto', true]
    ])
  })

  it('uses cross-platform install dirs, QODER_CONFIG_DIR/QODER_CLI_HOME config paths, and sign-in/install commands', async () => {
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
    expect(
      QODER_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODER_CLI_HOME: '/alt-home' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/alt-home', '.qoder', 'settings.json')])

    const pinned = await QODER_LAUNCH_SPEC.account.resolve({
      launchEnv: { QODER_CONFIG_DIR: '/custom/qoder' },
      stateDirectory: '/state'
    })
    expect(pinned).toEqual({ variable: 'QODER_CONFIG_DIR', path: '/custom/qoder' })

    const cliHomePinned = await QODER_LAUNCH_SPEC.account.resolve({
      launchEnv: { QODER_CONFIG_DIR: '', QODER_CLI_HOME: '/alt-home' },
      stateDirectory: '/state'
    })
    expect(cliHomePinned).toEqual({
      variable: 'QODER_CONFIG_DIR',
      path: join('/alt-home', '.qoder')
    })

    expect(agentSessionSetupFor('qoder')?.loginCommand).toEqual(['qodercli'])
    expect(QODER_LAUNCH_SPEC.loginCommand).toEqual(['qodercli'])
    expect(agentSessionSignInCommand('qoder', { remote: false })).toBe('qodercli')
    expect(agentSessionInstallCommand('qoder', 'linux')).toBe(
      'curl -fsSL https://qoder.com/install | bash'
    )
    expect(agentSessionInstallCommand('qoder', 'win32')).toContain('https://qoder.com/install.ps1')
  })

  it('owns qoder history rows and guards terminal resume invocations independently of qoder-cn', () => {
    expect(historyRowOwners('qoder')).toContain('qoder')

    const owned: StructuredProviderSessionOwnership = {
      sessionId: 'chat-1',
      workspaceId: 'wt-1',
      provider: 'qoder',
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
        family: 'qoder',
        id: 'sess-1',
        home: { variable: 'QODER_CONFIG_DIR', path: '/home/u/.qoder' }
      }
    }

    const targeted = parseResumeInvocations('qodercli --resume sess-1')
    expect(targeted).toHaveLength(1)
    expect(targeted[0]).toMatchObject({ provider: 'qoder', target: 'sess-1' })
    expect(resumesOwnedSession(targeted[0]!, owned)).toBe(true)

    const alias = parseResumeInvocations('qoder -r sess-1')
    expect(alias).toHaveLength(1)
    expect(alias[0]).toMatchObject({ provider: 'qoder', target: 'sess-1' })
    expect(resumesOwnedSession(alias[0]!, owned)).toBe(true)

    const other = parseResumeInvocations('qodercli -r sess-2')
    expect(other).toHaveLength(1)
    expect(resumesOwnedSession(other[0]!, owned)).toBe(false)

    const cnResume = parseResumeInvocations('qoderclicn --resume sess-1')
    expect(cnResume).toHaveLength(1)
    expect(cnResume[0]).toMatchObject({ provider: 'qoder-cn', target: 'sess-1' })
    expect(resumesOwnedSession(cnResume[0]!, owned)).toBe(false)

    const targetless = parseResumeInvocations('qodercli --continue')
    expect(targetless).toHaveLength(1)
    expect(targetless[0]).toMatchObject({ provider: 'qoder', target: null })
    expect(resumesOwnedSession(targetless[0]!, owned)).toBe(true)

    expect(parseResumeInvocations('qodercli --acp')).toEqual([])
  })
})
