import type { RecoveryTranscriptReader } from '../../../providers/accounts/account-recovery-history'
import {
  hostSelectionId,
  writeHostSwitchState
} from '../../../providers/accounts/host-account-mutation-queue'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'
import { antigravityChatSignIn } from '../../../antigravity/antigravity-chat-account'
import type {
  AccountSwitchSettings,
  AccountSwitchStatePatch
} from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { onwardAdapterMethods } from '../../../providers/accounts/automatic-switch-onward'
import { createOtherSavedAccountCheck } from '../../../providers/accounts/other-saved-account'
import type { AntigravityAccountSelectResult } from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { RuntimeAccountController } from '../environment/runtime-account-controller'
import { resolveHostStructuredAgentLaunchEnvironment } from '../launch/structured-agent-launch-support'
import type { RecoveryContextCache } from '../lifecycle/structured-session-recovery-options'
import type { AntigravityHostSwitch } from '../../session-lifecycle/projection/antigravity-running-pane-account-move'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { createPersistedPaneAccountOps } from '../../terminal/identity/terminal-pane-account-match'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { createManagedDataSwitchAdapter } from '../../../managed-data-accounts/automatic-managed-data-account-switch'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { onProfileSignIn } from '../../../managed-data-accounts/profile-sign-in-marks'
import { subscribeOwnerUsageEvents } from '../environment/runtime-account-change-subscription'
import { AutomaticAccountRecoveryCoordinator } from '../../../providers/accounts/automatic-account-recovery'
import type { ManagedDataAccountProvider } from '../../../../shared/agent-accounts/managed-account-types'
import {
  createCodexAutomaticTerminalAdapter,
  type CodexAutomaticTerminalRuntime
} from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'

export type HostAutomaticSwitchAdapterDeps = {
  settings: () => AccountSwitchSettings
  isAgyHost: () => boolean
  isAgyHostReady?: () => Promise<boolean>
  stateKey: (provider: AutomaticAccountSwitchProvider, now: number, extra?: string) => string
  launchAccountId?: (record: AgentSessionRecord) => string | undefined
  hostAccountSelection: (
    provider: OrderedAccountProvider
  ) => ReturnType<RuntimeAccountController['hostAccountSelection']>
  usageRateLimits: () => RateLimitService | null
  structuredAgentLaunchEnv: (
    provider: OrderedAccountProvider,
    settings: AccountSwitchSettings
  ) => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome: (provider: OrderedAccountProvider) => Promise<AgentSessionAccountHome | null>
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  requireStore: () => {
    getSettings: () => AccountSwitchSettings
    updateSettings?: (
      patch: AccountSwitchStatePatch,
      options?: { notifyListeners?: boolean }
    ) => void
    onSettingsChanged?: (
      listener: (updates: Readonly<Record<string, unknown>>) => void
    ) => () => void
    flushPendingOrThrowAsync?: (opts: {
      drainToStableGeneration: boolean
      trackedOnly: boolean
    }) => Promise<void>
  }
  onAntigravityAccountSwitched: (
    change: AntigravityHostSwitch
  ) => Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>>
  onAutomaticClaudeAccountSelected: () => void
  registerDisposer?: (dispose: () => void) => void
  terminalRuntime: AutomaticTerminalRuntime & CodexAutomaticTerminalRuntime
}

export function createHostAutomaticSwitchAdapters(
  deps: HostAutomaticSwitchAdapterDeps
): ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter> {
  const transcripts = new WeakMap<AgentSessionRecord, RecoveryContextCache>()
  const terminalRuntime = deps.terminalRuntime.persistedPaneAccounts
    ? deps.terminalRuntime
    : {
        ...deps.terminalRuntime,
        persistedPaneAccounts: createPersistedPaneAccountOps(
          deps.terminalRuntime.ptysById,
          (pty) => deps.terminalRuntime.paneOfPty(pty),
          agentHookServer
        )
      }
  const claudeTerminal = createClaudeAutomaticTerminalAdapter(terminalRuntime)
  const codexTerminal = createCodexAutomaticTerminalAdapter(terminalRuntime)
  const agyTerminal = createAntigravityAutomaticTerminalAdapter(terminalRuntime)

  const managedAdapter = (
    provider: OrderedAccountProvider,
    label: string
  ): AutomaticSwitchAdapter => {
    const terminal = provider === 'claude' ? claudeTerminal : codexTerminal
    const otherSavedAccount = createOtherSavedAccountCheck(provider)
    const transcript: RecoveryTranscriptReader = async (record, env, assertCurrent) => {
      const { structuredSessionRecoveryOptions } =
        await import('../lifecycle/structured-session-recovery-options')
      const cache = transcripts.get(record) ?? {}
      transcripts.set(record, cache)
      const recovery = await structuredSessionRecoveryOptions(record, env, {
        cache,
        resolveWorkspacePath: deps.resolveWorkspacePath,
        assertCurrent
      })
      return recovery.transcriptPath
    }
    const launchEnv = () => ({
      ...process.env,
      ...deps.structuredAgentLaunchEnv(provider, deps.settings())
    })
    let inFlightSwitch: Promise<void> | null = null
    return {
      provider,
      label,
      accountCount: () => deps.settings()[`${provider}ManagedAccounts`]?.length ?? 0,
      pendingMutation: () =>
        inFlightSwitch ?? deps.hostAccountSelection(provider)?.whenAccountMutationIdle(),
      historyTarget: () => hostSelectionId(provider, deps.settings()),
      canFollow: async (cut, current, timeoutMs) => {
        const target = hostSelectionId(provider, deps.settings())
        const { canFollowManagedAccount } =
          await import('../../../providers/accounts/account-recovery-history')
        return canFollowManagedAccount(
          provider,
          cut,
          () => current() && hostSelectionId(provider, deps.settings()) === target,
          transcript,
          launchEnv(),
          () => deps.hostLaunchHome(provider),
          timeoutMs
        )
      },
      after: () => automaticAccountSwitchAfter(deps.settings(), provider),
      idle: () => deps.hostAccountSelection(provider)?.accountMutationIdle() ?? true,
      stateKey: (now) => deps.stateKey(provider, now),
      hasOtherAccount: () => otherSavedAccount(deps.settings()),
      ...onwardAdapterMethods(provider, deps.settings),
      ...(terminal ? { terminal } : {}),
      switch: async (input) => {
        if (inFlightSwitch) {
          return { reasons: [], deferred: input.cuts, settled: inFlightSwitch }
        }
        const selection = deps.hostAccountSelection(provider)
        if (selection && !selection.accountMutationIdle()) {
          return { reasons: [], deferred: input.cuts, settled: selection.whenAccountMutationIdle() }
        }
        if (!selection) {
          return
        }
        const { promise: flight, resolve: releaseFlight } = Promise.withResolvers<void>()
        inFlightSwitch = flight
        try {
          const store = deps.requireStore()
          const { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } =
            await import('../../../providers/accounts/automatic-account-switch')
          return await switchAccountAfterLimit(
            { ...input, provider },
            {
              lane: MANAGED_ACCOUNT_LANES[provider],
              settings: deps.settings,
              saveState: (patch) => {
                writeHostSwitchState(store, patch)
              },
              rateLimits: deps.usageRateLimits(),
              markSignedOut: (id, signedOutAt) => selection.markAccountSignedOut(id, signedOutAt),
              now: Date.now,
              launchEnv,
              launchHome: deps.launchHome,
              hostLaunchHome: () => deps.hostLaunchHome(provider),
              transcript,
              deferChatHistory: true,
              canPrepare: selection.accountMutationIdle,
              select: async (id, beforeCommit) => {
                const moved = await selection.selectHostAccountIfIdle(id, beforeCommit)
                if (moved?.activeAccountId === id && provider === 'claude') {
                  deps.onAutomaticClaudeAccountSelected()
                }
                return moved
              }
            }
          )
        } finally {
          inFlightSwitch = null
          releaseFlight()
        }
      }
    }
  }

  const antigravityAdapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () =>
      deps.isAgyHost() ? automaticAccountSwitchAfter(deps.settings(), 'antigravity') : Infinity,
    idle: () => true,
    stateKey: (now) =>
      deps.stateKey('antigravity', now, `:${antigravityChatSignIn.get().revision}`),
    ...onwardAdapterMethods('antigravity', deps.settings, deps.launchAccountId),
    terminal: agyTerminal,
    switch: async (input) => {
      const store = deps.requireStore()
      if (
        !(await (deps.isAgyHostReady ? deps.isAgyHostReady() : deps.isAgyHost())) ||
        !store.flushPendingOrThrowAsync ||
        !store.updateSettings
      ) {
        return
      }
      const rateLimits = deps.usageRateLimits()
      const { switchAntigravityAfterLimit } =
        await import('../../../providers/accounts/automatic-antigravity-account-switch')
      return switchAntigravityAfterLimit(input, {
        runtime: {
          requireStore: () => store,
          getUsageRateLimits: () => rateLimits,
          onAntigravityAccountSwitched: (change) => deps.onAntigravityAccountSwitched(change)
        },
        settings: deps.settings,
        saveState: (patch) => {
          writeHostSwitchState(store, patch)
        },
        flushState: () =>
          store.flushPendingOrThrowAsync!({
            drainToStableGeneration: false,
            trackedOnly: true
          }),
        launchEnvironment: (value) =>
          resolveHostStructuredAgentLaunchEnvironment('antigravity', value, true),
        now: Date.now
      })
    }
  }

  const dataAdapter = (provider: ManagedDataAccountProvider, label: string) =>
    createManagedDataSwitchAdapter(provider, label, {
      settings: deps.settings,
      saveState: (patch) => writeHostSwitchState(deps.requireStore(), patch),
      service: getManagedDataAccountService,
      stateKey: (now, extra) => deps.stateKey(provider, now, extra),
      now: Date.now
    })

  // OpenCode and OpenCode 2 share one profile pool, so one adapter decides both.
  const openCode = dataAdapter('opencode', 'OpenCode')
  const devin = dataAdapter('devin', 'Devin')
  onProfileSignIn((provider, id, signedIn) => {
    const adapter = provider === 'opencode' ? openCode : devin
    if (signedIn) {
      adapter.signedIn(id)
    } else {
      void adapter.hopAfterSignOut(id).catch(() => {})
    }
  })
  if (deps.registerDisposer) {
    const store = deps.requireStore()
    const recovery = new AutomaticAccountRecoveryCoordinator({
      settings: deps.settings,
      saveState: (p) => writeHostSwitchState(store, p),
      onSettingsChanged: store.onSettingsChanged ? (l) => store.onSettingsChanged!(l) : undefined,
      subscribeUsageEvents: (l) => subscribeOwnerUsageEvents(deps.terminalRuntime.accounts, l),
      rateLimits: deps.usageRateLimits,
      hostAccountSelection: deps.hostAccountSelection,
      launchEnv: (p, v) => ({ ...process.env, ...deps.structuredAgentLaunchEnv(p, v) }),
      hostLaunchHome: deps.hostLaunchHome,
      onAutomaticClaudeAccountSelected: deps.onAutomaticClaudeAccountSelected,
      agy: {
        ready: () => (deps.isAgyHostReady ? deps.isAgyHostReady() : deps.isAgyHost()),
        runtime: {
          requireStore: deps.requireStore,
          getUsageRateLimits: deps.usageRateLimits,
          onAntigravityAccountSwitched: deps.onAntigravityAccountSwitched
        },
        launchEnv: (v) => resolveHostStructuredAgentLaunchEnvironment('antigravity', v, true)
      },
      managedDataService: getManagedDataAccountService
    })
    deps.registerDisposer(() => recovery.dispose())
  }
  return new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    ...[
      managedAdapter('claude', 'Claude'),
      managedAdapter('codex', 'Codex'),
      antigravityAdapter
    ].map((adapter) => [adapter.provider, adapter] as const),
    ['opencode', openCode],
    ['opencode2', openCode],
    ['devin', devin]
  ])
}
