import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { expect } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { botMessageBody } from '../../bots/runs/bot-run-message-body'
import {
  AUTOMATION_AGENT_CALLER,
  automationRunOperationId
} from '../launch/automation-run-operation'
import { rpcCallerOperationKey } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'

export const HOUR = 3_600_000

export function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Morning check',
    prompt: 'Check status',
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'ws-1',
    baseBranch: null,
    timezone: 'UTC',
    rrule: 'FREQ=HOURLY;BYMINUTE=0',
    dtstart: NOW,
    enabled: true,
    nextRunAt: NOW,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

export function makeAutomationRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Morning check',
    scheduledFor: NOW,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    outputSnapshot: null,
    usage: null,
    error: null,
    startedAt: null,
    dispatchedAt: null,
    createdAt: NOW,
    ...overrides
  }
}

/** Sends a run's prompt into the chat as the run does, and waits until its agent has it. */
async function sendRunPrompt(
  rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>,
  run: AutomationRun,
  /** `reuse-send`: a plain scheduled chat's own send, which leaves the receipt its run is found by. */
  purpose: 'run-message' | 'reuse-send' = 'run-message'
) {
  const id = automationRunOperationId(run, purpose)
  const asBot = botMessageBody('Check status', {
    automationRun: {
      runId: run.id,
      automation: {
        id: run.automationId,
        name: run.title,
        enabled: true,
        nextRunAt: NOW,
        updatedAt: NOW,
        dtstart: NOW,
        rrule: 'FREQ=HOURLY',
        workspaceId: 'ws-1'
      },
      trigger: run.trigger,
      instructionsLength: 12
    }
  })
  const body = purpose === 'reuse-send' ? hostTestMessage('Check status') : asBot
  const fields = { body: agentSessionMessagePayload(body) }
  const callerKey = rpcCallerOperationKey(AUTOMATION_AGENT_CALLER)
  await rig.host.send(purpose === 'reuse-send' ? { callerKey } : QUEUED_RIG_CALLER, {
    envelope: rig.envelope(fields, 'agentSession.send', id),
    ...fields,
    body
  })
  await eventually(() =>
    expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
  )
  return id
}

export async function setup(
  hops: number,
  onSwitch?: () => void,
  options?: {
    enabled?: boolean
    asleep?: () => boolean
    pick?: () => number
    asRun?: AutomationRun
    asPlainRun?: AutomationRun
    /** Codex, whose rewind this rig can carry out. */
    rewinds?: true
  }
) {
  let n = 0
  let clock = NOW + 1000
  const homes = ['/A', '/B', '/C']
  const picked = () => options?.pick?.() ?? -1
  const home = () => ({
    variable: options?.rewinds ? ('CODEX_HOME' as const) : ('CLAUDE_CONFIG_DIR' as const),
    path: homes[picked() >= 0 ? picked() : n]
  })
  const rig = await createQueuedMessageTestRig({
    ...(options?.rewinds
      ? { rewind: async () => ({ ok: true as const }) }
      : { agent: 'claude' as const }),
    restartable: true,
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    accountKey: () => home().path,
    now: () => clock,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    usageLimitAutoContinue: {
      accountWitness: () => home().path,
      isAccountSwitchingEnabled: () => picked() < 0,
      launchAccountId: () => home().path,
      accountUsage: async (_provider, accountHome) =>
        picked() === 2 && 'path' in accountHome && accountHome.path === '/C'
          ? {
              scope: '/C',
              account: {
                key: '/C',
                refresh: () => false,
                read: () => ({
                  provider: 'claude' as const,
                  status: 'ok' as const,
                  updatedAt: clock,
                  session: {
                    usedPercent: 100,
                    resetsAt: NOW + 7_200_000,
                    windowMinutes: 300,
                    resetDescription: null
                  },
                  weekly: null,
                  error: null
                })
              }
            }
          : undefined,
      isAutomaticAccountSwitchingOn: () => picked() < 0 && hops > 0,
      isEnabled: () => options?.enabled ?? true,
      isWorkspaceAsleep: () => options?.asleep?.() ?? false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            onwardAccount: () => (picked() < 0 && n === 1 ? homes[n] : undefined),
            stateKey: () => `v${n}`,
            hasOtherAccount: () => n < hops,
            switch: async ({ cuts }) => {
              if (n >= hops) {
                return undefined
              }
              n++
              onSwitch?.()
              return { ...cuts[0], movedTo: homes[n], handled: cuts }
            }
          }
        ]
      ])
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  host.deps.launchAccountHome = async () => home()
  await host.tabs.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const id = options?.asRun
    ? await sendRunPrompt(rig, options.asRun)
    : options?.asPlainRun
      ? await sendRunPrompt(rig, options.asPlainRun, 'reuse-send')
      : await rig.workingSend()
  const send = {
    sessionId: SESSION,
    clientMessageId: id,
    fingerprint: (await journal.reads.submission(id))!.payloadFingerprint
  }
  const turn = async (
    msg: string,
    name: string,
    kind: 'limit' | 'ok' | 'out',
    at: number,
    resetsAt = NOW + 3_600_000
  ) => {
    await rig.settleAccepted(msg, name)
    await appendRunningTurn(journal, {
      fence: fence(),
      name,
      at,
      userItemId: agentJournalSubmissionKey(msg)
    })
    if (kind === 'limit') {
      await appendUsageLimitedTurn(journal, {
        fence: fence(),
        name,
        at,
        userItemId: agentJournalSubmissionKey(msg),
        resetsAt
      })
    } else if (kind === 'out') {
      await appendFailedTurn(
        journal,
        { fence: fence(), name, at, userItemId: agentJournalSubmissionKey(msg) },
        agentSessionFailureFact('notSignedIn', {})
      )
    } else {
      const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${name}-r` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `answer ${name}` }] },
        { fence: fence(), turnScope: { kind: 'turn', turnItemId } }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: name },
        {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'success',
          startedAt: at,
          completedAt: at,
          userItemId: agentJournalSubmissionKey(msg)
        },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  const continued = async (count: number) => {
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      if (host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(rig.dispatch.mock.calls.length).toBe(count)
    })
    return rig.dispatch.mock.calls.at(-1)![0].clientMessageId
  }
  return {
    rig,
    host,
    id,
    turn,
    continued,
    send,
    fence,
    bot: () =>
      watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host }).next({ ...send }),
    cut: () => journal.reads.usageLimitCut(),
    clock: (t: number) => {
      clock = t
    }
  }
}

/** Clears the chat's context with the real command. */
export async function clearChat(t: Awaited<ReturnType<typeof setup>>) {
  const fields = agentSessionConversationCommandFields('clear')
  const cleared = await t.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: {
      ...t.rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId()),
      expectedRuntimeFence: t.fence()
    },
    command: 'clear'
  })
  expect(cleared).toMatchObject({ ok: true })
}
