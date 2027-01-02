import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  UNRESOLVED_OWNER_HOST_ID
} from '#shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import {
  forgetHostStructuredAgents,
  loadHostStructuredAgents,
  readRegisteredAgentIcon
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { getAgentLabel } from './agent-catalog'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import {
  automationAgentFilterKey,
  automationRowExecutionHostId,
  filterAutomationAgentOptions,
  formatAutomationAgentFilterValues
} from '@/components/automations/listing/automation-list-agent-filter'
import {
  EMPTY_AUTOMATION_LIST_FILTER,
  filterAutomationListRows
} from '@/components/automations/listing/automation-list-view'
import {
  makeAutomation,
  makeAutomationListRow
} from '@/components/automations/automations-page-fixtures'
import { queuedCommandStop } from '@/components/native-chat/queue/structured-agent-session-sending-queued-cards'
import { structuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import { resourceChatName } from '@/components/status-bar/resources/popover/resource-chat-name'
import { resourceChatExecutionHostId } from '@/components/status-bar/resources/popover/resource-usage-chat-row'
import { pendingSwitchWords } from '@/components/native-chat/session/options/controls/HarnessPendingSwitchNotice'
import { buildBotNewChatSearchOptions } from '@/components/bots/chats/bot-new-chat-search-options'
import { botDefaultPermissionTooltip } from '@/components/bots/settings-view/bot-default-permission-copy'
import {
  automationAgentLabel,
  automationCatalogRefExecutionHostId
} from '@/components/automations/authoring/automation-bot-runs-in-chat'
import { botHomeAgentSwitchConfirmCopy } from '@/components/bots/home-chat/bot-home-agent-switch-confirm'
import { transcriptTailRow } from '@/components/native-chat/conversation/slots/native-chat-transcript-tail-row'
import {
  nativeChatForkCommand,
  nativeChatSessionAttachmentNotReadyNotice
} from '@/components/native-chat/composer/submit/use-native-chat-structured-composer-transport'
import { getCompactAgentSecondary } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import { summarizeAgentIdentities } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-summary'
import { botItemWorkerExecutionHostId } from '@/components/bots/items/activity/BotItemActivityList'
import { translate } from '@/i18n/i18n'
import type { Bot } from '#shared/bot-types'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { NativeChatForkRowAction } from '@/components/native-chat/messages/actions/use-native-chat-fork'
import { useAppStore } from '@/store/index'
import type { QueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'

const { callRuntimeRpcMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const PAIRED_ENV_ID = 'env-paired-test'
const PAIRED_HOST_ID = toRuntimeExecutionHostId(PAIRED_ENV_ID)
const SECOND_PAIRED_ENV_ID = 'wsl:lab-box'
const SECOND_PAIRED_HOST_ID = toRuntimeExecutionHostId(SECOND_PAIRED_ENV_ID)
const CUSTOM_AGENT_ID = 'custom-acp-shared-bot'
const CAPS = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]

function makeRegisteredAgent(overrides: {
  agent: string
  displayName?: string
  iconUrl?: string
  iconMonochrome?: boolean
}) {
  return {
    agent: overrides.agent,
    providerId: 'acp',
    displayName: overrides.displayName,
    iconUrl: overrides.iconUrl,
    iconMonochrome: overrides.iconMonochrome,
    capabilities: { steering: 'queue' }
  }
}

function setPairedRuntimeId(runtimeId: string): void {
  const next = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
  next.set(PAIRED_ENV_ID, {
    status: {
      runtimeId,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: 1
  })
  useAppStore.setState({ runtimeStatusByEnvironmentId: next })
}

async function seedHostAgents(
  hostId: string,
  runtimeId: string | null,
  agents: ReturnType<typeof makeRegisteredAgent>[]
): Promise<void> {
  if (hostId === PAIRED_HOST_ID && runtimeId) {
    setPairedRuntimeId(runtimeId)
  }
  callRuntimeRpcMock.mockResolvedValueOnce({ agents })
  await loadHostStructuredAgents(hostId, CAPS, runtimeId, true)
}

describe('host-scoped custom agent labels, icons, filter search, and queued command stop (STA-44025)', () => {
  const originalSettings = useAppStore.getState().settings
  const originalStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID, PAIRED_HOST_ID, SECOND_PAIRED_HOST_ID])
  })

  afterEach(() => {
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID, PAIRED_HOST_ID, SECOND_PAIRED_HOST_ID])
    useAppStore.setState({
      settings: originalSettings,
      runtimeStatusByEnvironmentId: originalStatuses
    })
  })

  it('scopes local and paired automation filter options, search, and row hosts by execution host', async () => {
    const localCustom: CustomAcpAgentConfig = {
      id: CUSTOM_AGENT_ID,
      name: 'Local Bot',
      command: 'local-bot',
      args: []
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customAcpAgents: [localCustom] })
    })
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Office Bot' })
    ])

    expect(getAgentLabel(CUSTOM_AGENT_ID, LOCAL_EXECUTION_HOST_ID)).toBe('Local Bot')
    expect(filterAutomationAgentOptions([localCustom], 'Local Bot')).toEqual([
      {
        id: automationAgentFilterKey(CUSTOM_AGENT_ID, LOCAL_EXECUTION_HOST_ID),
        agentId: CUSTOM_AGENT_ID,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        label: 'Local Bot'
      }
    ])
    expect(filterAutomationAgentOptions([localCustom], 'Office Bot')).toEqual([])

    // Paired host selected in host filter resolves and searches the paired host's own custom agents.
    const pairedHostKey = `host:runtime:${PAIRED_ENV_ID}:self`
    const hostEntries = [
      {
        stableKey: 'host:desktop:self',
        authorityLabel: 'This computer',
        stableRef: { authority: { kind: 'desktop' as const }, selector: { kind: 'self' as const } }
      },
      {
        stableKey: pairedHostKey,
        authorityLabel: 'Office Mac',
        stableRef: {
          authority: { kind: 'runtime' as const, environmentId: PAIRED_ENV_ID },
          selector: { kind: 'self' as const }
        }
      }
    ]
    expect(
      filterAutomationAgentOptions([localCustom], 'Office Bot', {
        selectedHostKeys: [pairedHostKey],
        hostEntries
      })
    ).toEqual([
      {
        id: automationAgentFilterKey(CUSTOM_AGENT_ID, PAIRED_HOST_ID),
        agentId: CUSTOM_AGENT_ID,
        executionHostId: PAIRED_HOST_ID,
        label: 'Office Bot'
      }
    ])
    expect(
      filterAutomationAgentOptions([localCustom], 'Local Bot', {
        selectedHostKeys: [pairedHostKey],
        hostEntries
      })
    ).toEqual([])
    expect(
      automationRowExecutionHostId({
        catalogRef: {
          authority: { kind: 'runtime', environmentId: PAIRED_ENV_ID },
          selector: { kind: 'self' }
        }
      })
    ).toBe(PAIRED_HOST_ID)
    expect(automationRowExecutionHostId({ catalogRef: null })).toBe(LOCAL_EXECUTION_HOST_ID)

    // Stale local catalog after a local rename resolves to the updated local settings name immediately.
    await seedHostAgents(LOCAL_EXECUTION_HOST_ID, null, [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Old Local Name' })
    ])
    expect(getAgentLabel(CUSTOM_AGENT_ID, LOCAL_EXECUTION_HOST_ID)).toBe('Local Bot')
    expect(filterAutomationAgentOptions([localCustom], 'Local Bot')).toEqual([
      {
        id: automationAgentFilterKey(CUSTOM_AGENT_ID, LOCAL_EXECUTION_HOST_ID),
        agentId: CUSTOM_AGENT_ID,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        label: 'Local Bot'
      }
    ])
  })

  it('does not leak local labels onto paired, ssh, unparseable, or restarted-runtime hosts', async () => {
    const localCustom: CustomAcpAgentConfig = {
      id: CUSTOM_AGENT_ID,
      name: 'Local Dev',
      command: 'local-dev',
      args: []
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customAcpAgents: [localCustom] })
    })
    await seedHostAgents(LOCAL_EXECUTION_HOST_ID, null, [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Local Dev' })
    ])
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [makeRegisteredAgent({ agent: CUSTOM_AGENT_ID })])

    expect(getAgentLabel(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBe('ACP Shared Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, 'ssh:box-1')).toBe('ACP Shared Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, 'not-a-valid-host')).toBe('ACP Shared Bot')

    // After a paired runtime restarts, stale agents from the previous runtimeId are ignored.
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Stale Remote' })
    ])
    expect(getAgentLabel(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBe('Stale Remote')
    setPairedRuntimeId('rt-2')
    expect(getAgentLabel(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBe('ACP Shared Bot')
  })

  it('threads executionHostId through queuedCommandStop and attachmentInvalid delivery notices', async () => {
    await seedHostAgents(LOCAL_EXECUTION_HOST_ID, null, [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Local Dev' })
    ])
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Remote Prod' })
    ])

    const cards: QueuedMessageCard[] = [
      {
        messageId: 'm1',
        position: 0,
        text: 'hello',
        state: 'waiting',
        hold: 'turn',
        switchesTo: CUSTOM_AGENT_ID,
        waitsForBackgroundTasks: true
      }
    ]
    const result = queuedCommandStop(
      {
        commandStopFence: 7,
        chatAgent: 'codex',
        hasPendingPrompt: false,
        stopping: false,
        admit: () => null,
        editTransport: {
          sessionId: 'sess-1',
          target: { kind: 'environment', environmentId: PAIRED_ENV_ID }
        }
      },
      cards,
      async (_keys, _pending, action) => action()
    )

    expect(result.commandStop?.executionHostId).toBe(PAIRED_HOST_ID)
    expect(
      structuredAgentLabel(result.commandStop!.agent, result.commandStop!.executionHostId)
    ).toBe('Remote Prod')

    const rejection: AgentSessionFailureFact = {
      kind: 'attachmentInvalid',
      attachment: { reason: 'unsupportedType' }
    }
    const notices = structuredAgentSessionDeliveryNotices({
      pending: [],
      submissions: [
        {
          clientMessageId: 'sub-1',
          fence: 1,
          payloadFingerprint: 'fp-1',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'attachment-invalid',
          rejection,
          submittedAt: 1,
          resolvedAt: 2,
          targetSelection: { agent: CUSTOM_AGENT_ID }
        }
      ],
      agentName: 'Codex',
      executionHostId: PAIRED_HOST_ID,
      startFailures: []
    })
    const rejectedText = [...notices.values()][0]?.text ?? ''
    expect(rejectedText).toContain('Remote Prod')
    expect(rejectedText).not.toContain('Local Dev')
  })

  it('resolves host-scoped custom agent icon, fallback label, and Resource Usage chat host/name', async () => {
    await seedHostAgents(LOCAL_EXECUTION_HOST_ID, null, [
      makeRegisteredAgent({
        agent: CUSTOM_AGENT_ID,
        displayName: 'Local Dev',
        iconUrl: 'https://local.example/icon.png'
      })
    ])
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({
        agent: CUSTOM_AGENT_ID,
        displayName: 'Remote Prod',
        iconUrl: 'https://remote.example/icon.png'
      })
    ])

    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, PAIRED_HOST_ID)?.url).toBe(
      'https://remote.example/icon.png'
    )

    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Remote Prod' })
    ])
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBeNull()
    expect(getAgentLabel(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBe('Remote Prod')

    expect(resourceChatExecutionHostId(PAIRED_HOST_ID, 'wt-1')).toBe(PAIRED_HOST_ID)
    expect(resourceChatExecutionHostId(undefined, `${PAIRED_HOST_ID}|wt-1`, true)).toBe(
      PAIRED_HOST_ID
    )
    expect(resourceChatExecutionHostId(undefined, 'wt-1')).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(resourceChatExecutionHostId(undefined, 'wt-1', true)).toBe(LOCAL_EXECUTION_HOST_ID)

    const unnamedChat = {
      agentSessionId: 'chat-1',
      agent: CUSTOM_AGENT_ID,
      name: '',
      cpu: 0,
      memory: 0
    }
    expect(resourceChatName(unnamedChat, PAIRED_HOST_ID)).toBe('Remote Prod')
    expect(resourceChatName(unnamedChat, LOCAL_EXECUTION_HOST_ID)).toBe('Local Dev')
  })

  it('prefers local custom agent settings on unscoped and local lookups while keeping remote and invalid hosts isolated (STA-44186)', async () => {
    const localCustom: CustomAcpAgentConfig = {
      id: CUSTOM_AGENT_ID,
      name: 'Local Bot',
      command: 'local-bot',
      args: []
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customAcpAgents: [localCustom] })
    })
    // Paired host finishes loading before the local host.
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({
        agent: CUSTOM_AGENT_ID,
        displayName: 'Office Bot',
        iconUrl: 'https://office.example/icon.png'
      })
    ])
    await seedHostAgents(LOCAL_EXECUTION_HOST_ID, null, [
      makeRegisteredAgent({
        agent: CUSTOM_AGENT_ID,
        displayName: 'Old Local Bot',
        iconUrl: 'https://local.example/icon.png'
      })
    ])

    expect(getAgentLabel(CUSTOM_AGENT_ID)).toBe('Local Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, LOCAL_EXECUTION_HOST_ID)).toBe('Local Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, ' local ')).toBe('Local Bot')
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, ' local ')?.url).toBe(
      'https://local.example/icon.png'
    )

    // Remote, unparseable, blank, and restarted-runtime hosts stay strictly isolated.
    expect(getAgentLabel(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBe('Office Bot')
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, PAIRED_HOST_ID)?.url).toBe(
      'https://office.example/icon.png'
    )
    expect(getAgentLabel(CUSTOM_AGENT_ID, 'ssh:box-1')).toBe('ACP Shared Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, 'not-a-valid-host')).toBe('ACP Shared Bot')
    expect(getAgentLabel(CUSTOM_AGENT_ID, '')).toBe('ACP Shared Bot')
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, '')).toBeNull()
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, 'not-a-valid-host')).toBeNull()
    setPairedRuntimeId('rt-2')
    expect(readRegisteredAgentIcon(CUSTOM_AGENT_ID, PAIRED_HOST_ID)).toBeNull()

    // Local custom CLI agent sharing an ID with a paired ACP agent prefers the local name.
    const localCli = {
      id: CUSTOM_AGENT_ID,
      name: 'Local CLI',
      command: 'local-cli',
      args: []
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customCliAgents: [localCli] })
    })
    expect(getAgentLabel(CUSTOM_AGENT_ID)).toBe('Local CLI')

    // Unscoped paired-only agent (not in local settings) still resolves the paired name.
    useAppStore.setState({ settings: createGlobalSettingsFixture({}) })
    setPairedRuntimeId('rt-1')
    expect(getAgentLabel(CUSTOM_AGENT_ID)).toBe('Office Bot')
  })

  it('scopes paired automation detail, chat tail, composer notices, bot switch confirm, side-chat search, and compact rows to the paired host (STA-44237)', async () => {
    const localCustom: CustomAcpAgentConfig = {
      id: CUSTOM_AGENT_ID,
      name: 'Local Bot',
      command: 'local-bot',
      args: []
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customAcpAgents: [localCustom] })
    })
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Office Bot' })
    ])

    const pairedCatalogHost = automationCatalogRefExecutionHostId({
      authority: { kind: 'runtime', environmentId: PAIRED_ENV_ID }
    })
    expect([pairedCatalogHost, automationCatalogRefExecutionHostId(null)]).toEqual([
      PAIRED_HOST_ID,
      LOCAL_EXECUTION_HOST_ID
    ])
    const botAuto = {
      agentId: CUSTOM_AGENT_ID,
      bot: { botId: 'b1', runsIn: 'new' as const, resultsTo: 'chat' as const }
    }
    expect([
      automationAgentLabel(botAuto, pairedCatalogHost),
      automationAgentLabel(botAuto, LOCAL_EXECUTION_HOST_ID)
    ]).toEqual(['Office Bot', 'Local Bot'])

    const forkRowAction: NativeChatForkRowAction = {
      support: { kind: 'known', fork: 'checkpoint' },
      pendingItemId: null,
      request: async () => undefined
    }
    const pairedCopies = [
      pendingSwitchWords(translate, {
        pendingSwitch: { agent: CUSTOM_AGENT_ID },
        targetModelLabel: undefined,
        target: { kind: 'environment', environmentId: PAIRED_ENV_ID }
      }),
      nativeChatSessionAttachmentNotReadyNotice(CUSTOM_AGENT_ID, true, translate, PAIRED_HOST_ID),
      nativeChatForkCommand(
        {
          fork: {
            ...forkRowAction,
            contextFloorSequence: 0,
            forkableItemIds: new Set(),
            latestTurnForkableItemIds: new Set(),
            rowAction: forkRowAction,
            forkLatest: () => 'none'
          },
          sideChat: undefined
        },
        true,
        CUSTOM_AGENT_ID,
        PAIRED_HOST_ID
      )?.run() ?? '',
      botHomeAgentSwitchConfirmCopy('Helper', CUSTOM_AGENT_ID, undefined, PAIRED_HOST_ID).title,
      botDefaultPermissionTooltip({
        agent: CUSTOM_AGENT_ID,
        fellBackFrom: 'full-access',
        resolvedLabel: 'Ask before edits',
        hostLabel: 'Office Mac',
        executionHostId: PAIRED_HOST_ID,
        t: translate
      })
    ]
    for (const text of pairedCopies) {
      expect(text).toContain('Office Bot')
      expect(text).not.toContain('Local Bot')
    }

    const tail = transcriptTailRow(true, null, {
      rows: [
        {
          id: 'u-1',
          role: 'user',
          blocks: [{ type: 'text', text: 'hi' }],
          timestamp: 1,
          source: 'transcript'
        }
      ],
      liveTurnAnswered: false,
      liveTurnKey: 'u-1',
      deliveryNotices: undefined,
      inSubagent: false,
      agent: CUSTOM_AGENT_ID,
      executionHostId: PAIRED_HOST_ID
    })
    expect(tail.waitingFor).toBe('Office Bot')

    const pairedBot: Bot = stampBotHost(PAIRED_HOST_ID, {
      id: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: 'Helper',
      folder: 'helper',
      folderWorkspaceId: 'folder:helper',
      agent: CUSTOM_AGENT_ID,
      avatar: null,
      paused: false,
      members: [],
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      createdAt: 1,
      updatedAt: 1
    })
    const searchOption = buildBotNewChatSearchOptions(
      pairedBot,
      [{ agent: CUSTOM_AGENT_ID }],
      {},
      translate
    )[0]
    expect(searchOption?.label).toBe('Office Bot')
    expect(searchOption?.aliases).toContain('office bot')
    expect(searchOption?.aliases).not.toContain('local bot')

    const compactRow: DashboardAgentRow = {
      paneKey: 'tab-1:leaf-1',
      agentType: CUSTOM_AGENT_ID,
      state: 'done',
      startedAt: 1,
      entry: {
        paneKey: 'tab-1:leaf-1',
        state: 'done',
        prompt: 'hello',
        updatedAt: 1,
        stateStartedAt: 1,
        stateHistory: []
      },
      tab: {
        id: 'tab-1',
        ptyId: null,
        worktreeId: 'wt-1',
        title: '',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    }
    expect(
      getCompactAgentSecondary(compactRow, 10, true, undefined, {}, translate, {
        executionHostId: PAIRED_HOST_ID
      })
    ).toBe('Office Bot')
    expect(
      getCompactAgentSecondary(compactRow, 10, true, undefined, {}, translate, {
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ).toBe('Local Bot')
    const identitySummary = summarizeAgentIdentities([compactRow], translate, PAIRED_HOST_ID)
    expect(identitySummary).toContain('Office Bot')
    expect(identitySummary).not.toContain('Local Bot')

    expect([
      botItemWorkerExecutionHostId(
        { host: null, hostEnvironmentId: PAIRED_ENV_ID },
        LOCAL_EXECUTION_HOST_ID
      ),
      botItemWorkerExecutionHostId({ host: null, hostEnvironmentId: 'other-env' }, PAIRED_HOST_ID),
      botItemWorkerExecutionHostId(
        { host: 'Office Mac', hostEnvironmentId: undefined },
        PAIRED_HOST_ID
      ),
      botItemWorkerExecutionHostId({ host: null, hostEnvironmentId: undefined }, PAIRED_HOST_ID),
      getAgentLabel(CUSTOM_AGENT_ID, UNRESOLVED_OWNER_HOST_ID)
    ]).toEqual([
      PAIRED_HOST_ID,
      UNRESOLVED_OWNER_HOST_ID,
      UNRESOLVED_OWNER_HOST_ID,
      PAIRED_HOST_ID,
      'ACP Shared Bot'
    ])
  })

  it('keeps paired custom agent filters host-scoped across All hosts, host clearing, and built-ins (STA-44185)', async () => {
    const localCustom: CustomAcpAgentConfig = {
      id: CUSTOM_AGENT_ID,
      name: 'Local Bot',
      command: 'local-bot',
      args: []
    }
    const pairedOnlyId = 'custom-acp-office-only'
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ customAcpAgents: [localCustom] })
    })
    await seedHostAgents(PAIRED_HOST_ID, 'rt-1', [
      makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Office Bot' }),
      makeRegisteredAgent({ agent: pairedOnlyId, displayName: 'Deploy Helper' })
    ])

    const pairedHostKey = `host:runtime:${PAIRED_ENV_ID}:self`
    const secondPairedHostKey = `host:runtime:${encodeURIComponent(SECOND_PAIRED_ENV_ID)}:self`
    const hostEntries = [
      {
        stableKey: 'host:desktop:self',
        authorityLabel: 'This computer',
        stableRef: { authority: { kind: 'desktop' as const }, selector: { kind: 'self' as const } }
      },
      {
        stableKey: pairedHostKey,
        authorityLabel: 'Office Mac',
        stableRef: {
          authority: { kind: 'runtime' as const, environmentId: PAIRED_ENV_ID },
          selector: { kind: 'self' as const }
        }
      }
    ]
    const localRow = makeAutomationListRow({
      automation: makeAutomation({
        id: 'local-custom',
        name: 'Local run',
        agentId: CUSTOM_AGENT_ID
      }),
      catalogRef: hostEntries[0].stableRef
    })
    const pairedRow = makeAutomationListRow({
      automation: makeAutomation({
        id: 'paired-custom',
        name: 'Office run',
        agentId: CUSTOM_AGENT_ID
      }),
      catalogRef: hostEntries[1].stableRef
    })
    const pairedOnlyRow = makeAutomationListRow({
      automation: makeAutomation({ id: 'paired-only', name: 'Deploy run', agentId: pairedOnlyId }),
      catalogRef: hostEntries[1].stableRef
    })
    const localClaudeRow = makeAutomationListRow({
      automation: makeAutomation({ id: 'local-claude', name: 'Local Claude', agentId: 'claude' }),
      catalogRef: hostEntries[0].stableRef
    })
    const pairedClaudeRow = makeAutomationListRow({
      automation: makeAutomation({ id: 'paired-claude', name: 'Office Claude', agentId: 'claude' }),
      catalogRef: hostEntries[1].stableRef
    })
    const allRows = [localRow, pairedRow, pairedOnlyRow, localClaudeRow, pairedClaudeRow]

    // Pick Office Bot while filtered to Office Mac.
    const officeOption = filterAutomationAgentOptions([localCustom], 'Office Bot', {
      selectedHostKeys: [pairedHostKey],
      hostEntries
    })[0]
    expect(officeOption).toEqual({
      id: `${PAIRED_HOST_ID}|${CUSTOM_AGENT_ID}`,
      agentId: CUSTOM_AGENT_ID,
      executionHostId: PAIRED_HOST_ID,
      label: 'Office Bot'
    })
    expect(formatAutomationAgentFilterValues([officeOption.id], [pairedHostKey], hostEntries)).toBe(
      'Office Bot'
    )

    // Clearing Host keeps Office Bot labeled with Office Mac, checked in the menu, and matching only Office Mac rows.
    expect(formatAutomationAgentFilterValues([officeOption.id], [], hostEntries)).toBe(
      'Office Bot · Office Mac'
    )
    expect(
      filterAutomationListRows(allRows, {
        ...EMPTY_AUTOMATION_LIST_FILTER,
        agentIds: [officeOption.id]
      }).map((row) => row.automation.id)
    ).toEqual(['paired-custom'])
    expect(
      filterAutomationAgentOptions([localCustom], 'shared-bot', {
        selectedHostKeys: [],
        hostEntries,
        selectedAgentIds: [officeOption.id]
      })
    ).toEqual([
      {
        id: `${LOCAL_EXECUTION_HOST_ID}|${CUSTOM_AGENT_ID}`,
        agentId: CUSTOM_AGENT_ID,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        label: 'Local Bot · This computer'
      },
      {
        id: `${PAIRED_HOST_ID}|${CUSTOM_AGENT_ID}`,
        agentId: CUSTOM_AGENT_ID,
        executionHostId: PAIRED_HOST_ID,
        label: 'Office Bot · Office Mac'
      }
    ])

    // Selecting Local Bot under All hosts matches only local rows, never paired Office Bot rows.
    const localOption = filterAutomationAgentOptions([localCustom], 'Local Bot', {
      selectedHostKeys: [],
      hostEntries
    })[0]
    expect(localOption.id).toBe(`${LOCAL_EXECUTION_HOST_ID}|${CUSTOM_AGENT_ID}`)
    expect(
      filterAutomationListRows(allRows, {
        ...EMPTY_AUTOMATION_LIST_FILTER,
        agentIds: [localOption.id]
      }).map((row) => row.automation.id)
    ).toEqual(['local-custom'])

    // Paired-only custom agent stays labeled and toggleable under All hosts and even when switched to local host only.
    const deployOption = filterAutomationAgentOptions([localCustom], 'Deploy Helper', {
      selectedHostKeys: [],
      hostEntries
    })[0]
    expect(deployOption).toEqual({
      id: `${PAIRED_HOST_ID}|${pairedOnlyId}`,
      agentId: pairedOnlyId,
      executionHostId: PAIRED_HOST_ID,
      label: 'Deploy Helper · Office Mac'
    })
    expect(
      formatAutomationAgentFilterValues([deployOption.id], ['host:desktop:self'], hostEntries)
    ).toBe('Deploy Helper · Office Mac')
    expect(
      filterAutomationAgentOptions([localCustom], 'Deploy Helper', {
        selectedHostKeys: ['host:desktop:self'],
        hostEntries,
        selectedAgentIds: [deployOption.id]
      })
    ).toEqual([deployOption])

    // Legacy single-host scope narrows options and omits redundant host suffix when selectedHostKeys is empty.
    expect(
      filterAutomationAgentOptions([localCustom], 'shared-bot', {
        selectedHostKeys: [],
        legacyHostScopeKey: pairedHostKey,
        hostEntries
      })
    ).toEqual([officeOption])
    expect(
      formatAutomationAgentFilterValues([officeOption.id], [], hostEntries, {
        legacyHostScopeKey: pairedHostKey
      })
    ).toBe('Office Bot')

    // Unknown selected host key does not silently leak local custom agents.
    expect(
      filterAutomationAgentOptions([localCustom], 'Local Bot', {
        selectedHostKeys: ['host:runtime:missing-env:self'],
        hostEntries
      })
    ).toEqual([])

    // Two paired runtimes with colliding custom agent IDs stay distinct, and non-canonical keys deduplicate.
    const nextStatuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    nextStatuses.set(SECOND_PAIRED_ENV_ID, {
      status: {
        runtimeId: 'rt-lab-1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      checkedAt: 1
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: nextStatuses })
    callRuntimeRpcMock.mockResolvedValueOnce({
      agents: [makeRegisteredAgent({ agent: CUSTOM_AGENT_ID, displayName: 'Lab Bot' })]
    })
    await loadHostStructuredAgents(SECOND_PAIRED_HOST_ID, CAPS, 'rt-lab-1', true)
    const threeHostEntries = [
      ...hostEntries,
      {
        stableKey: secondPairedHostKey,
        authorityLabel: 'Lab Box',
        stableRef: {
          authority: { kind: 'runtime' as const, environmentId: SECOND_PAIRED_ENV_ID },
          selector: { kind: 'self' as const }
        }
      }
    ]
    const nonCanonicalLabKey = `runtime:${SECOND_PAIRED_ENV_ID}|${CUSTOM_AGENT_ID}`
    expect(
      filterAutomationAgentOptions([localCustom], 'shared-bot', {
        selectedHostKeys: [pairedHostKey, secondPairedHostKey],
        hostEntries: threeHostEntries,
        selectedAgentIds: [nonCanonicalLabKey]
      })
    ).toEqual([
      {
        id: `${PAIRED_HOST_ID}|${CUSTOM_AGENT_ID}`,
        agentId: CUSTOM_AGENT_ID,
        executionHostId: PAIRED_HOST_ID,
        label: 'Office Bot · Office Mac'
      },
      {
        id: `${SECOND_PAIRED_HOST_ID}|${CUSTOM_AGENT_ID}`,
        agentId: CUSTOM_AGENT_ID,
        executionHostId: SECOND_PAIRED_HOST_ID,
        label: 'Lab Bot · Lab Box'
      }
    ])

    // Paired runtime restart drops stale paired display names without leaking local custom names.
    setPairedRuntimeId('rt-2')
    expect(formatAutomationAgentFilterValues([officeOption.id], [], hostEntries)).toBe(
      'ACP Shared Bot · Office Mac'
    )

    // Built-in agents stay bare and continue matching across all hosts.
    const claudeOption = filterAutomationAgentOptions([localCustom], 'Claude', {
      selectedHostKeys: [pairedHostKey],
      hostEntries
    }).find((option) => option.agentId === 'claude')
    expect(claudeOption?.id).toBe('claude')
    expect(
      filterAutomationListRows(allRows, {
        ...EMPTY_AUTOMATION_LIST_FILTER,
        agentIds: [claudeOption!.id]
      }).map((row) => row.automation.id)
    ).toEqual(['local-claude', 'paired-claude'])
  })
})
