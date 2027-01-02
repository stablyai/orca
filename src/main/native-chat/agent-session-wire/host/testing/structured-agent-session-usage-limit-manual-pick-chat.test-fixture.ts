import { expect, onTestFinished } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  pickComposerModel,
  seedUsageLimitedChat,
  switchUsageLimitedChatModel
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

export function mailNotice(): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }
}

export function taskBrief(dispatchId = 'dispatch'): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    }
  }
}

export async function manualPickChat({
  sessionId = SESSION,
  reset = NOW + 3_600_000,
  switchingOn = false,
  read = false,
  refresh,
  continueOn = true,
  endUnknown = false,
  model,
  window
}: {
  window?: AgentSessionUsageLimitWindow
  continueOn?: boolean
  endUnknown?: boolean
  /** The chat's own account has usage readings from the start. */
  read?: boolean
  refresh?: (now: number) => ProviderRateLimits
  sessionId?: string
  reset?: number | null
  switchingOn?: boolean
  model?: string | null
} = {}) {
  let clock = NOW
  let selected = 'a'
  let floor = 0
  const waits: { asleep: boolean; otherBackAt?: number; adapter?: AutomaticSwitchAdapter } = {
    asleep: false
  }
  let autoSwitch = switchingOn
  let homePath = join(tmpdir(), 'orca-manual-pick-fixture', 'a')

  let readingSource: { home: string; provenance: string } | null = read
    ? { home: homePath, provenance: 'fixture' }
    : null
  let settings: { activeCodexManagedAccountId?: string } = {
    activeCodexManagedAccountId: selected
  }
  let limits: ProviderRateLimits | null = null
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: () => {
        if (refresh) {
          limits = refresh(clock)
        }
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    sessionId,
    now: () => clock,
    restartable: true,
    accountKey: () => selected,
    acquiredAccountHome: accountHome,
    attach: { accountHome: accountHome() },
    hostDeps: { launchAccountHome: async () => accountHome() },
    usageLimitAutoContinue: {
      isEnabled: () => continueOn,
      isAutomaticAccountSwitchingOn: () => autoSwitch,
      isAccountSwitchingEnabled: () => autoSwitch,
      launchAccountId: () => selected,
      moveAccountLabel: (_, id) => id.toUpperCase(),
      manualSwitchAt: () => floor,
      isWorkspaceAsleep: () => waits.asleep,
      subscribe: () => () => {},
      ...sources,
      earliestSwitchResetAt: () => waits.otherBackAt,
      get automaticSwitchAdapters() {
        return waits.adapter && new Map([[waits.adapter.provider, waits.adapter]])
      }
    }
  })
  onTestFinished(() => current.dispose())
  const ready = () =>
    eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
  await ready()
  await current.store.setSessionTabVisibility(sessionId, true)
  const journal = () => current.host.conversation(sessionId).then((s) => s.journal)
  const fence = () => current.store.getRecord(sessionId)!.lease.runtimeFence
  await seedUsageLimitedChat(current, sessionId, { model, reset, endUnknown, window })

  const queueAgent = async (text: string, options: RigSendOptions): Promise<string> => {
    const sent = await current.send(text, 'queue-if-active', { ...options, sessionId }).result
    if (!sent.ok || !('queued' in sent.value)) {
      throw new Error(`Expected ${text} to queue behind the limited turn`)
    }
    return sent.value.queued.messageId
  }

  const rest = () => {
    const { lifetime } = current.host.collaboratorsForTests()
    return current.host.serialize(sessionId, () =>
      lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
    )
  }

  const hostContinues = async () =>
    ((await (await journal()).reads.pendingSubmissions()) ?? []).filter(
      ({ origin, queuedMessageId }) => origin === 'host' && !queuedMessageId
    )

  return {
    current,
    host: current.host,
    fence,
    journal,
    queueAgent,
    ready,
    rest,
    hostContinues,
    waits,
    pickB: async (offset: number, manual = true, keepAgent = false, account = 'b') => {
      const nextHome = join(tmpdir(), 'orca-manual-pick-fixture', account)
      selected = account
      homePath = nextHome
      floor = manual ? NOW + offset : 0
      readingSource = { home: nextHome, provenance: 'fixture' }
      settings = { activeCodexManagedAccountId: selected }
      if (!keepAgent) {
        await rest()
      }
    },
    setSwitchingOn: (next: boolean) => {
      autoSwitch = next
      settings = { activeCodexManagedAccountId: selected }
    },
    pass: async (offset: number, next: ProviderRateLimits | null = limits) => {
      clock = NOW + offset
      limits = next
      await current.host.usageLimitContinue.tick()
      return hostContinues()
    },
    switchModel: async (nextModel: string, offset: number, composer = false) => {
      clock = NOW + offset
      const pick = composer ? pickComposerModel : switchUsageLimitedChatModel
      await pick(current, sessionId, nextModel, clock)
    }
  }
}
