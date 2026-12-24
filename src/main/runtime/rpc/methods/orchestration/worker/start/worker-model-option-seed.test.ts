import { expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const SESSION = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKSPACE = 'repo::worktree'

type Scenario = {
  name: string
  agent: TuiAgent
  model?: string
  effort?: string
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'nativeChatSessionOptions'
      | 'nativeChatPermissionMode'
      | 'agentLaunchChoices'
      | 'agentCmdOverrides'
      | 'agentPermissionDefault'
      | 'agentPermissionOverrides'
    >
  >
  coordinatorPermission?: 'ask' | 'auto' | 'full-access'
  /** The coordinator chat's agent; a worker's own agent unless a scenario starts across agents. */
  coordinatorAgent?: TuiAgent
  coordinatorCurrent?: {
    model?: string
    effort?: string
    confirmed?: string[]
    acceptedInputSources?: { model?: 'saved'; effort?: 'saved' }
  }
  terminalFallback?: boolean
  expected: Record<string, string>
}

const TERRA_SAVED = {
  codex: {
    model: 'gpt-6.2-terra',
    valuesByModel: {
      'gpt-6.2-terra': { effort: 'medium', serviceTier: 'fast' }
    }
  }
}

const TERRA_AND_SOL_SAVED = {
  codex: {
    model: 'gpt-6.2-terra',
    valuesByModel: {
      'gpt-6.2-terra': { effort: 'medium', serviceTier: 'fast' },
      'gpt-6.2-sol': { effort: 'high' }
    }
  }
}

const CLAUDE_SAVED = {
  claude: {
    model: 'claude-sonnet-4-6',
    valuesByModel: {
      'claude-sonnet-4-6': { effort: 'medium' }
    }
  }
}

const CLAUDE_BOTH_SAVED = {
  claude: {
    model: 'claude-sonnet-4-6',
    valuesByModel: {
      'claude-sonnet-4-6': { effort: 'medium' },
      'claude-opus-5-5[1m]': { effort: 'high' }
    }
  }
}

it.each<Scenario>([
  {
    name: 'same-agent terminal fallback inherits only supported model and effort',
    agent: 'codex',
    terminalFallback: true,
    coordinatorCurrent: { model: 'gpt-6.2-sol', effort: 'high', confirmed: ['model', 'effort'] },
    settings: {},
    expected: { model: 'gpt-6.2-sol', effort: 'high' }
  },
  {
    name: 'same-agent terminal fallback yields to explicit model flag in agentCmdOverrides',
    agent: 'codex',
    terminalFallback: true,
    coordinatorCurrent: { model: 'gpt-6.2-sol', effort: 'high', confirmed: ['model', 'effort'] },
    settings: { agentCmdOverrides: { codex: 'codex --model gpt-6.2-terra' } },
    expected: {}
  },
  {
    name: 'same-agent omitted selection inherits current effective picks rather than stale launch or settings',
    agent: 'antigravity',
    coordinatorCurrent: {
      model: 'gemini-3-flash',
      effort: 'high',
      confirmed: ['model', 'effort']
    },
    settings: { agentLaunchChoices: { antigravity: { model: 'gemini-3-pro' } } },
    expected: { model: 'gemini-3-flash', effort: 'high', permissionMode: 'full-access' }
  },
  {
    name: 'saved current picks are inherited without copying unrelated session options',
    agent: 'codex',
    coordinatorCurrent: {
      model: 'gpt-6.2-sol',
      effort: 'high',
      acceptedInputSources: { model: 'saved', effort: 'saved' }
    },
    settings: {},
    expected: { model: 'gpt-6.2-sol', effort: 'high', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol with no saved Sol entry drops Terra effort and serviceTier',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED
    },
    expected: { model: 'gpt-6.2-sol', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol ignores remembered Sol valuesByModel picks from prior chats',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_AND_SOL_SAVED
    },
    expected: { model: 'gpt-6.2-sol', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol with explicit --effort overrides saved Sol entry and Settings > Agents',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    effort: 'low',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_AND_SOL_SAVED,
      agentLaunchChoices: {
        codex: { model: 'gpt-6.2-sol', options: { effort: 'xhigh' } }
      }
    },
    expected: { model: 'gpt-6.2-sol', effort: 'low', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol ignores Settings > Agents options pinned to a different model',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED,
      agentLaunchChoices: {
        codex: { model: 'gpt-6.2-terra', options: { effort: 'medium', serviceTier: 'fast' } }
      }
    },
    expected: { model: 'gpt-6.2-sol', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol applies Settings > Agents options when configured for Sol',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_AND_SOL_SAVED,
      agentLaunchChoices: {
        codex: { model: 'gpt-6.2-sol', options: { effort: 'xhigh' } }
      }
    },
    expected: { model: 'gpt-6.2-sol', effort: 'xhigh', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol applies model-agnostic Settings > Agents options',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED,
      agentLaunchChoices: {
        codex: { options: { effort: 'xhigh' } }
      }
    },
    expected: { model: 'gpt-6.2-sol', effort: 'xhigh', permissionMode: 'full-access' }
  },
  {
    name: 'Codex --model Sol preserves inherited coordinator permission mode',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    coordinatorPermission: 'ask',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED
    },
    expected: { model: 'gpt-6.2-sol', permissionMode: 'ask' }
  },
  {
    name: 'Codex without --model seeds from Settings > Agents and ignores remembered chat picks',
    agent: 'codex',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_AND_SOL_SAVED,
      agentLaunchChoices: {
        codex: { model: 'gpt-6.2-sol', options: { effort: 'xhigh', serviceTier: 'fast' } }
      }
    },
    expected: {
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      serviceTier: 'fast',
      permissionMode: 'full-access'
    }
  },
  {
    name: 'Codex without --model or Settings > Agents default ignores remembered chat picks',
    agent: 'codex',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED
    },
    expected: { permissionMode: 'full-access' }
  },
  {
    name: 'Claude --model Opus with no saved Opus entry drops Sonnet effort',
    agent: 'claude',
    model: 'claude-opus-5-5[1m]',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_SAVED
    },
    expected: { model: 'claude-opus-5-5[1m]', permissionMode: 'full-access' }
  },
  {
    name: 'Claude --model Opus ignores remembered Opus valuesByModel picks from prior chats',
    agent: 'claude',
    model: 'claude-opus-5-5[1m]',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_BOTH_SAVED
    },
    expected: { model: 'claude-opus-5-5[1m]', permissionMode: 'full-access' }
  },
  {
    name: 'Claude --model Opus with explicit --effort overrides Settings > Agents',
    agent: 'claude',
    model: 'claude-opus-5-5[1m]',
    effort: 'low',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_BOTH_SAVED,
      agentLaunchChoices: {
        claude: { model: 'claude-opus-5-5[1m]', options: { effort: 'high' } }
      }
    },
    expected: { model: 'claude-opus-5-5[1m]', effort: 'low', permissionMode: 'full-access' }
  },
  {
    name: 'Claude without --model seeds from Settings > Agents and ignores remembered chat picks',
    agent: 'claude',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_BOTH_SAVED,
      agentLaunchChoices: {
        claude: { model: 'claude-sonnet-4-6', options: { effort: 'medium' } }
      }
    },
    expected: { model: 'claude-sonnet-4-6', effort: 'medium', permissionMode: 'full-access' }
  },
  {
    name: 'Antigravity leveled --model does not inherit default effort from Settings > Agents',
    agent: 'antigravity',
    model: 'gemini-4-neon-medium',
    settings: {
      nativeChatPermissionMode: 'full-access',
      agentLaunchChoices: {
        antigravity: { options: { effort: 'high' } }
      }
    },
    expected: { model: 'gemini-4-neon-medium', permissionMode: 'full-access' }
  },
  {
    name: 'DSH --model and --effort seed structured chat workers directly',
    agent: 'dsh',
    model: 'deepseek-official/deepseek-v4-flash',
    effort: 'max',
    settings: {
      nativeChatPermissionMode: 'full-access'
    },
    expected: {
      model: 'deepseek-official/deepseek-v4-flash',
      effort: 'max',
      permissionMode: 'full-access'
    }
  },
  {
    // Its start, not its seed, finds out whether the account offers Auto (#56673).
    name: 'Antigravity worker keeps a Claude coordinator in Auto',
    agent: 'antigravity',
    coordinatorAgent: 'claude',
    coordinatorPermission: 'auto',
    settings: {},
    expected: { permissionMode: 'auto' }
  },
  {
    // A worker agent set to its own settings starts on them, not the chat's Full access (#59514).
    name: 'Codex set to its own settings ignores a Claude coordinator in Full access',
    agent: 'codex',
    coordinatorAgent: 'claude',
    coordinatorPermission: 'full-access',
    settings: {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'own' }
    },
    expected: { permissionMode: 'own' }
  }
])('$name', async (scenario) => {
  const { db, runtime } = createWorkerReleaseFixture()
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION })),
    provider: scenario.coordinatorAgent ?? scenario.agent,
    permissionMode:
      scenario.coordinatorPermission ?? (scenario.coordinatorCurrent ? 'full-access' : undefined),
    options: {
      model: 'stale-launch-model',
      effort: 'low',
      serviceTier: 'fast',
      privateOption: 'never-inherit'
    }
  }
  const caller: OrchestrationSessionCaller = {
    address: ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: SESSION,
    sessionId: SESSION,
    workspaceId: WORKSPACE
  }
  const create = vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      ...scenario.settings,
      nativeChatProviders: { [scenario.agent]: true }
    })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue(
    scenario.terminalFallback ? { supported: false, reason: 'agent' } : { supported: true }
  )
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider,
      agent: provider,
      runtimeKind: 'native',
      location: { ...record.location, workspaceId: WORKSPACE },
      accountHome: record.accountHome,
      options: runtime.structuredAgentSessionLaunchSeedOptions(provider)
    })
  )
  const host = {
    readOptions: async () => ({ models: [], current: scenario.coordinatorCurrent ?? {} }),
    create,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => (id === SESSION ? record : null),
        getConversation: (id: string) =>
          id === SESSION ? agentSessionConversationView(record) : null,
        listConversations: () => [agentSessionConversationView(record)],
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  try {
    const receipt = await startWorker(
      {
        from:
          scenario.coordinatorPermission || scenario.coordinatorCurrent ? ADDRESS : 'term_coord',
        spec: 'Do work',
        agent: scenario.agent,
        ...(scenario.model ? { model: scenario.model } : {}),
        ...(scenario.effort ? { effort: scenario.effort } : {})
      },
      {
        runtime,
        orchestrationCaller:
          scenario.coordinatorPermission || scenario.coordinatorCurrent ? caller : undefined
      }
    )
    if (scenario.terminalFallback) {
      expect(receipt).toMatchObject({
        mode: { mode: 'terminal' },
        launch: {
          requested: { agent: scenario.agent, model: null, effort: null },
          effective: {
            agent: scenario.agent,
            model: scenario.expected.model ?? null,
            effort: scenario.expected.effort ?? null
          }
        }
      })
      expect(vi.mocked(runtime.createTerminal).mock.lastCall?.[1]?.launchPreferences ?? {}).toEqual(
        scenario.expected
      )
    } else {
      expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.lastCall?.[1].options).toEqual(scenario.expected)
    }
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
})
