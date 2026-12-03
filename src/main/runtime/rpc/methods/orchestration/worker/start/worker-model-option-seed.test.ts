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
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const SESSION = testOrcaSessionId('7d2e4a1b-9c3f-4e8a-8b12-3f4a5b6c7d8e')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const WORKSPACE = 'repo::worktree'
const BOT_HOME = 'example-bot'

type Scenario = {
  name: string
  agent: TuiAgent
  model?: string
  effort?: string
  settings: Partial<
    Pick<
      GlobalSettings,
      'nativeChatSessionOptions' | 'nativeChatPermissionMode' | 'agentLaunchChoices'
    >
  >
  coordinatorPermission?: 'ask' | 'full-access'
  callerKind?: 'terminal-bot' | 'peer'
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
    name: 'Codex --model Sol uses Sol saved valuesByModel entry instead of Terra',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_AND_SOL_SAVED
    },
    expected: { model: 'gpt-6.2-sol', effort: 'high', permissionMode: 'full-access' }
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
    name: 'Codex without --model keeps the new-chat seed unchanged',
    agent: 'codex',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: TERRA_SAVED
    },
    expected: {
      model: 'gpt-6.2-terra',
      effort: 'medium',
      serviceTier: 'fast',
      permissionMode: 'full-access'
    }
  },
  {
    name: 'terminal caller in a Bot home seeds a worker placed in an unowned workspace',
    agent: 'codex',
    settings: { nativeChatSessionOptions: TERRA_SAVED, nativeChatPermissionMode: 'full-access' },
    callerKind: 'terminal-bot',
    expected: {
      model: 'gpt-6.2-astra',
      effort: 'high',
      serviceTier: 'priority',
      permissionMode: 'full-access'
    }
  },
  {
    name: 'terminal caller preserves an explicit worker model and inherits other Bot fields',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    settings: { nativeChatSessionOptions: TERRA_SAVED, nativeChatPermissionMode: 'full-access' },
    callerKind: 'terminal-bot',
    expected: {
      model: 'gpt-6.2-sol',
      effort: 'high',
      serviceTier: 'priority',
      permissionMode: 'full-access'
    }
  },
  {
    name: 'a peer placing a worker in an unowned workspace has no local caller Bot',
    agent: 'codex',
    settings: { nativeChatSessionOptions: TERRA_SAVED, nativeChatPermissionMode: 'full-access' },
    callerKind: 'peer',
    expected: {
      model: 'gpt-6.2-terra',
      effort: 'medium',
      serviceTier: 'fast',
      permissionMode: 'full-access'
    }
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
    name: 'Claude --model Opus uses Opus saved valuesByModel entry instead of Sonnet',
    agent: 'claude',
    model: 'claude-opus-5-5[1m]',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_BOTH_SAVED
    },
    expected: { model: 'claude-opus-5-5[1m]', effort: 'high', permissionMode: 'full-access' }
  },
  {
    name: 'Claude --model Opus with explicit --effort overrides saved Opus entry',
    agent: 'claude',
    model: 'claude-opus-5-5[1m]',
    effort: 'low',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_BOTH_SAVED
    },
    expected: { model: 'claude-opus-5-5[1m]', effort: 'low', permissionMode: 'full-access' }
  },
  {
    name: 'Claude without --model keeps the new-chat seed unchanged',
    agent: 'claude',
    settings: {
      nativeChatPermissionMode: 'full-access',
      nativeChatSessionOptions: CLAUDE_SAVED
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
  }
])('$name', async (scenario) => {
  const { db, runtime } = createWorkerReleaseFixture()
  if (scenario.callerKind) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller workspace is read.
    vi.mocked(runtime.showTerminal).mockResolvedValue({ worktreeId: `folder:${BOT_HOME}` } as never)
  }
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION })),
    provider: scenario.agent,
    permissionMode: scenario.coordinatorPermission
  }
  const caller: OrchestrationSessionCaller = {
    address: ADDRESS,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: SESSION,
    sessionId: SESSION,
    workspaceId: WORKSPACE
  }
  if (scenario.callerKind === 'peer') {
    vi.spyOn(runtime, 'ensureOrchestrationPeerMailRelay').mockImplementation(() => {})
  }
  const peer =
    scenario.callerKind === 'peer'
      ? peerCoordinatorCaller(
          db.admitPeerRun({
            peerFingerprint: 'example-peer',
            peerRun: {
              runId: 'example-run',
              conversationId: 'example-conversation',
              label: 'Example'
            }
          })
        )
      : undefined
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
    getBots: () =>
      scenario.callerKind
        ? [
            {
              id: 'example',
              folderWorkspaceId: BOT_HOME,
              agent: 'codex',
              launch: {
                model: 'gpt-6.2-astra',
                options: { effort: 'high', serviceTier: 'priority' }
              }
            }
          ]
        : [],
    getSettings: () => ({
      ...scenario.settings,
      nativeChatProviders: { [scenario.agent]: true }
    })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({ supported: true })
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
        from: peer?.address ?? (scenario.coordinatorPermission ? ADDRESS : 'term_coord'),
        spec: 'Do work',
        ...(scenario.callerKind ? { worktree: `id:${WORKSPACE}` } : {}),
        agent: scenario.agent,
        ...(scenario.model ? { model: scenario.model } : {}),
        ...(scenario.effort ? { effort: scenario.effort } : {})
      },
      {
        runtime,
        orchestrationCaller: peer ?? (scenario.coordinatorPermission ? caller : undefined)
      }
    )
    expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.lastCall?.[1].options).toEqual(scenario.expected)
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
})
