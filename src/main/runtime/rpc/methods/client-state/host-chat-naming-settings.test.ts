import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  HostChatNamingUpdateSchema,
  applyHostChatNamingUpdate,
  hostChatNamingUpdateFromSourceControlAiPatch,
  projectHostChatNamingSettings,
  projectWslHostChatNamingPush,
  readHostChatNamingSettings
} from '../../../../../shared/settings/host-chat-naming-settings'
import { keepsAutomaticGeneration } from '../../../../native-chat/conversation-naming/structured-chat-automatic-generation'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { CLIENT_UI_METHODS } from './client-ui'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-host-chat-naming-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

const paired = { kind: 'runtime-paired', grants: [] } as const
const desktopPerson: RpcDispatchStreamingOptions = {
  callerScope: paired,
  pairedDeviceId: 'desktop-1',
  clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
}

const refusedForChatNaming: Record<string, RpcDispatchStreamingOptions> = {
  "this host's own orca CLI": {},
  'the orca CLI over a desktop pairing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'a paired browser': {
    callerScope: { ...paired, browser: true },
    pairedDeviceId: 'browser-1',
    clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  },
  'a phone': {
    callerScope: { kind: 'mobile' },
    pairedDeviceId: 'phone-1',
    clientKind: 'mobile'
  }
}

function settingsRecordOf(result: unknown): Record<string, unknown> {
  if (
    result &&
    typeof result === 'object' &&
    'settings' in result &&
    result.settings &&
    typeof result.settings === 'object'
  ) {
    return Object.fromEntries(Object.entries(result.settings))
  }
  throw new Error('Expected settings object in RPC result')
}

describe('paired remote host chat naming settings (#72122)', () => {
  it('projects, persists, and activates chat naming (antigravityChatNaming + conversationName recipe/model/customCommand) without clobbering other sourceControlAi actions', async () => {
    const dataFile = join(directory, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })
    store.updateSettings({
      sourceControlAi: {
        enabled: true,
        agentId: null,
        selectedModelByAgent: {},
        selectedThinkingByModel: {},
        customAgentCommand: '',
        instructionsByOperation: { commitMessage: '', pullRequest: '', branchName: '' },
        actions: {
          commitMessage: { agentId: 'claude', commandInputTemplate: 'custom commit {basePrompt}' },
          fixCommitFailure: { agentId: 'codex', commandInputTemplate: 'fix it' }
        },
        modelOverridesByOperation: {
          commitMessage: { selectedModelByAgent: { claude: 'claude-sonnet-4-5' } }
        }
      }
    })
    const runtime = new OrcaRuntimeService(store)
    const dispatch = (
      method: 'settings.get' | 'settings.update' | 'settings.updatePRBotAuthorOverride',
      params: unknown,
      options: RpcDispatchStreamingOptions = desktopPerson
    ) =>
      new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
        { id: 'chat-naming', authToken: 'test', method, params },
        options
      )

    const initial = await dispatch('settings.get', null)
    expect(initial.ok).toBe(true)
    if (!initial.ok) {
      return
    }
    expect(initial.result).toMatchObject({
      settings: {
        nativeChatAutoName: true,
        antigravityChatNaming: false,
        chatNaming: {
          recipe: { commandInputTemplate: '{basePrompt}' },
          customAgentCommand: ''
        }
      }
    })
    expect(
      keepsAutomaticGeneration(store.getSettings(), {
        provider: 'codex',
        location: {
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          wslDistro: null,
          workspaceId: 'repo-1::/tmp/wt',
          workspaceKind: 'git-worktree'
        }
      })
    ).toBe(false)

    // Non-desktop callers never receive chatNaming in settings.get, settings.update, or settings.updatePRBotAuthorOverride replies.
    for (const [who, options] of Object.entries(refusedForChatNaming)) {
      const read = await dispatch('settings.get', null, options)
      expect(read.ok, `${who} settings.get should succeed`).toBe(true)
      if (read.ok) {
        const readSettings = settingsRecordOf(read.result)
        expect(Object.hasOwn(readSettings, 'chatNaming'), `${who} must not see chatNaming`).toBe(
          false
        )
      }
      const denied = await dispatch(
        'settings.update',
        { chatNaming: { customAgentCommand: 'evil-cmd' } },
        options
      )
      expect(denied, `${who} should be refused`).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    const prBotReply = await dispatch(
      'settings.updatePRBotAuthorOverride',
      { author: 'bot-user', isBot: true },
      refusedForChatNaming['a paired browser']
    )
    expect(prBotReply.ok).toBe(true)
    if (prBotReply.ok) {
      expect(Object.hasOwn(settingsRecordOf(prBotReply.result), 'chatNaming')).toBe(false)
    }

    // Unrelated updates omit chatNaming and antigravityChatNaming so paired web tabs keep their own.
    const unrelatedReply = await dispatch('settings.update', { machineName: 'linux-box' })
    expect(unrelatedReply.ok).toBe(true)
    if (unrelatedReply.ok) {
      const replySettings = settingsRecordOf(unrelatedReply.result)
      expect(Object.hasOwn(replySettings, 'chatNaming')).toBe(false)
      expect(Object.hasOwn(replySettings, 'antigravityChatNaming')).toBe(false)
    }

    const updated = await dispatch('settings.update', {
      antigravityChatNaming: true,
      chatNaming: {
        recipe: {
          agentId: 'codex',
          agentArgs: '--fast',
          commandInputTemplate: 'Short title: {basePrompt}'
        },
        modelChoice: {
          selectedModelByAgent: { codex: 'gpt-5.4-mini' },
          selectedModelByAgentByHost: { local: { codex: 'gpt-5.4-mini' } },
          selectedThinkingByModel: { 'gpt-5.4-mini': 'low' }
        },
        customAgentCommand: 'my-namer {prompt}'
      }
    })
    expect(updated.ok).toBe(true)

    store.flushOrThrow()
    const persisted = readPersistedState(dataFile).settings
    expect(persisted.antigravityChatNaming).toBe(true)
    expect(persisted.sourceControlAi?.actions?.conversationName).toEqual({
      agentId: 'codex',
      agentArgs: '--fast',
      commandInputTemplate: 'Short title: {basePrompt}'
    })
    expect(persisted.sourceControlAi?.modelOverridesByOperation?.conversationName).toEqual({
      selectedModelByAgent: { codex: 'gpt-5.4-mini' },
      selectedModelByAgentByHost: { local: { codex: 'gpt-5.4-mini' } },
      selectedThinkingByModel: { 'gpt-5.4-mini': 'low' }
    })
    expect(persisted.sourceControlAi?.customAgentCommand).toBe('my-namer {prompt}')
    // Unrelated sourceControlAi actions and model overrides must remain intact.
    expect(persisted.sourceControlAi?.actions?.commitMessage).toEqual({
      agentId: 'claude',
      commandInputTemplate: 'custom commit {basePrompt}'
    })
    expect(persisted.sourceControlAi?.actions?.fixCommitFailure).toEqual({
      agentId: 'codex',
      commandInputTemplate: 'fix it'
    })
    expect(persisted.sourceControlAi?.modelOverridesByOperation?.commitMessage).toEqual({
      selectedModelByAgent: { claude: 'claude-sonnet-4-5' }
    })
    // Remote server now actually triggers automatic chat naming!
    expect(
      keepsAutomaticGeneration(persisted, {
        provider: 'codex',
        location: {
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          wslDistro: null,
          workspaceId: 'repo-1::/tmp/wt',
          workspaceKind: 'git-worktree'
        }
      })
    ).toBe(true)
  })

  it('preserves unrelated WSL customAgentCommand, explicitly clears WSL model overrides, handles 201+ discovered models, and emits diff-only recipe patches', () => {
    // 1. WSL push preserves an unrelated WSL custom commit generator when desktop does not use custom naming.
    const wslExisting = {
      enabled: true,
      agentId: null,
      selectedModelByAgent: {},
      selectedThinkingByModel: {},
      customAgentCommand: 'linux-commit-gen {prompt}',
      instructionsByOperation: { commitMessage: '', pullRequest: '', branchName: '' },
      actions: {
        commitMessage: { agentId: 'custom' as const },
        conversationName: {
          agentId: 'claude' as const,
          agentArgs: '--stale',
          commandInputTemplate: 'old'
        }
      },
      modelOverridesByOperation: {
        conversationName: { selectedModelByAgent: { codex: 'gpt-5.4-mini' } }
      }
    }
    const wslPush = projectWslHostChatNamingPush({
      sourceControlAi: {
        ...wslExisting,
        customAgentCommand: '',
        actions: { conversationName: { commandInputTemplate: '{basePrompt}' } },
        modelOverridesByOperation: {}
      }
    })
    expect(wslPush.customAgentCommand).toBeUndefined()
    expect(wslPush.modelChoice).toBeNull()
    expect(wslPush.recipe).toEqual({
      agentId: null,
      agentArgs: '',
      commandInputTemplate: '{basePrompt}'
    })
    const mergedWsl = applyHostChatNamingUpdate({ sourceControlAi: wslExisting }, wslPush)
    expect(mergedWsl.customAgentCommand).toBe('linux-commit-gen {prompt}')
    expect(mergedWsl.modelOverridesByOperation?.conversationName).toBeUndefined()
    expect(mergedWsl.actions?.conversationName).toEqual({
      agentId: null,
      agentArgs: '',
      commandInputTemplate: '{basePrompt}'
    })

    // 2. 201+ discovered OpenCode models round-trip cleanly, and nested discovery merges preserve sibling agents and non-local host entries.
    const manyModels = Array.from({ length: 205 }, (_, i) => ({
      id: `model-${i}`,
      label: `Model ${i}`
    }))
    const projectedMany = projectHostChatNamingSettings({
      sourceControlAi: {
        ...wslExisting,
        agentId: 'codex',
        discoveredModelsByAgentByHost: {
          local: { opencode: manyModels },
          'ssh:unrelated': { opencode: manyModels }
        }
      },
      commitMessageAi: {
        enabled: true,
        agentId: 'codex',
        selectedModelByAgent: { codex: 'gpt-5.4-mini' },
        selectedThinkingByModel: {},
        customPrompt: '',
        customAgentCommand: ''
      }
    })
    const parsedMany = readHostChatNamingSettings({ chatNaming: projectedMany })
    expect(parsedMany?.discoveredModelsByAgentByHost?.local?.opencode).toHaveLength(205)
    expect(parsedMany?.discoveredModelsByAgentByHost?.['ssh:unrelated']).toBeUndefined()
    expect(parsedMany?.inheritedAgentId).toBe('codex')
    expect(parsedMany?.inheritedModelChoice?.selectedModelByAgent?.codex).toBe('gpt-5.4-mini')

    const withNestedMerge = applyHostChatNamingUpdate(
      {
        sourceControlAi: {
          ...wslExisting,
          modelOverridesByOperation: {
            conversationName: {
              selectedModelByAgentByHost: {
                local: { codex: 'gpt-5.4-mini' },
                'ssh:other': { claude: 'claude-sonnet-4-5' }
              }
            }
          },
          discoveredModelsByAgentByHost: {
            local: { codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }] },
            'ssh:other': { opencode: [{ id: 'other', label: 'Other' }] }
          },
          discoveredAtByAgentByHost: {
            local: { codex: 100 }
          }
        }
      },
      {
        modelChoice: {
          selectedModelByAgentByHost: { local: { codex: 'gpt-5.4' } }
        },
        discoveredModelsByAgentByHost: {
          local: { opencode: [{ id: 'opencode-1', label: 'OpenCode 1' }] }
        },
        discoveredAtByAgentByHost: {
          local: { opencode: 200 }
        }
      }
    )
    expect(
      withNestedMerge.modelOverridesByOperation?.conversationName?.selectedModelByAgentByHost
    ).toEqual({
      local: { codex: 'gpt-5.4' },
      'ssh:other': { claude: 'claude-sonnet-4-5' }
    })
    expect(withNestedMerge.discoveredModelsByAgentByHost).toEqual({
      local: {
        codex: [{ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }],
        opencode: [{ id: 'opencode-1', label: 'OpenCode 1' }]
      },
      'ssh:other': { opencode: [{ id: 'other', label: 'Other' }] }
    })
    expect(withNestedMerge.discoveredAtByAgentByHost).toEqual({
      local: { codex: 100, opencode: 200 }
    })

    // 3. Diff-only recipe patch for agent selection does not resend unchanged template/args, and oversized input fails validation instead of truncating.
    const diff = hostChatNamingUpdateFromSourceControlAiPatch(
      {
        recipe: { agentId: null, commandInputTemplate: 'custom {basePrompt}', agentArgs: '--old' },
        customAgentCommand: ''
      },
      (current) => ({
        actions: {
          ...current.actions,
          conversationName: { ...current.actions?.conversationName, agentId: 'codex' }
        }
      })
    )
    expect(diff).toEqual({ recipe: { agentId: 'codex' } })

    const oversized = hostChatNamingUpdateFromSourceControlAiPatch(
      {
        recipe: { agentId: null, commandInputTemplate: '{basePrompt}' },
        customAgentCommand: ''
      },
      (current) => ({
        actions: {
          ...current.actions,
          conversationName: {
            ...current.actions?.conversationName,
            commandInputTemplate: 'x'.repeat(40_000)
          }
        }
      })
    )
    expect(HostChatNamingUpdateSchema.safeParse(oversized).success).toBe(false)

    // 4. Clearing the last local modelChoice (null) preserves hidden non-local host selections.
    const clearedLocalOnly = applyHostChatNamingUpdate(
      {
        sourceControlAi: {
          ...wslExisting,
          modelOverridesByOperation: {
            conversationName: {
              selectedModelByAgent: { codex: 'gpt-5.4-mini' },
              selectedModelByAgentByHost: {
                local: { codex: 'gpt-5.4-mini' },
                'ssh:other': { claude: 'claude-sonnet-4-5' }
              }
            }
          }
        }
      },
      { modelChoice: null }
    )
    expect(clearedLocalOnly.modelOverridesByOperation?.conversationName).toEqual({
      selectedModelByAgentByHost: {
        'ssh:other': { claude: 'claude-sonnet-4-5' }
      }
    })

    // 5. WSL push preserves inherited top-level agentId/model only when CLI naming is active (not when using the chat agent by default).
    const defaultChatAgentWslPush = projectWslHostChatNamingPush({
      sourceControlAi: {
        ...wslExisting,
        agentId: 'custom',
        selectedModelByAgent: { codex: 'gpt-5.4-mini' },
        customAgentCommand: 'desktop-commit-cmd {prompt}',
        actions: { conversationName: { commandInputTemplate: '{basePrompt}' } },
        modelOverridesByOperation: {}
      }
    })
    expect(defaultChatAgentWslPush.recipe?.agentId).toBeNull()
    expect(defaultChatAgentWslPush.customAgentCommand).toBeUndefined()
    expect(defaultChatAgentWslPush.modelChoice).toBeNull()

    const inheritedWslPush = projectWslHostChatNamingPush({
      sourceControlAi: {
        ...wslExisting,
        agentId: 'custom',
        selectedModelByAgent: { codex: 'gpt-5.4-mini' },
        customAgentCommand: 'my-inherited-namer {prompt}',
        actions: {
          conversationName: { agentArgs: '--fast', commandInputTemplate: '{basePrompt}' }
        },
        modelOverridesByOperation: {}
      }
    })
    expect(inheritedWslPush.recipe?.agentId).toBe('custom')
    expect(inheritedWslPush.customAgentCommand).toBe('my-inherited-namer {prompt}')
    expect(inheritedWslPush.modelChoice?.selectedModelByAgent?.codex).toBe('gpt-5.4-mini')

    // 6. Modern selectedModelByAgent outranks legacy commitMessageAi.selectedModelByAgentByHost.local in projected inheritedModelChoice.
    const precedenceProjected = projectHostChatNamingSettings({
      sourceControlAi: {
        ...wslExisting,
        selectedModelByAgent: { codex: 'gpt-5.4-mini' }
      },
      commitMessageAi: {
        enabled: true,
        agentId: 'codex',
        selectedModelByAgent: { codex: 'gpt-5.4' },
        selectedModelByAgentByHost: { local: { codex: 'gpt-5.4' } },
        selectedThinkingByModel: {},
        customPrompt: '',
        customAgentCommand: ''
      }
    })
    expect(precedenceProjected.inheritedModelChoice?.selectedModelByAgent?.codex).toBe(
      'gpt-5.4-mini'
    )
    expect(
      precedenceProjected.inheritedModelChoice?.selectedModelByAgentByHost?.local?.codex
    ).toBeUndefined()
  })
})
