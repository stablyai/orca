import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { nativeChatShellEnvironmentPolicy } from '#shared/native-chat/settings/native-chat-shell-environment'
import {
  withClaudeConfigDirEnv,
  withoutInheritedClaudeConfigDir
} from '../../../claude/structured/launch/claude-config-dir-pin'
import { claudeUsesNonSubscriptionAuth } from '../../../rate-limits/providers/claude/claude-non-subscription-auth'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { switchTargetHold } from './switch-target-hold'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { roomReadingAt } from '../../../../shared/settings/account-fallback-cooldowns'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'
import { antigravityChatSignIn } from '../../../antigravity/chat/antigravity-chat-account'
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
import type { AntigravityHostSwitch } from '../../session-lifecycle/projection/antigravity-running-pane-move-types'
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
import type { ManagedDataAccountProvider } from '../../../../shared/agent-accounts/managed-account-types'
import {
  createCodexAutomaticTerminalAdapter,
  type CodexAutomaticTerminalRuntime
} from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'
import { runAdvanceBlockedCodexSelectionForResume } from '../../../codex/history/resume/codex-resume-account-eligibility'

export type HostAutomaticSwitchAdapterDeps = {
  settings: () => AccountSwitchSettings
  isAgyHost: () => boolean
  isAgyHostReady?: () => Promise<boolean>
  stateKey: (provider: AutomaticAccountSwitchProvider, extra?: string) => string
  cooldownKeys: (provider: AutomaticAccountSwitchProvider, now: number) => readonly string[]
  launchAccountId?: (record: AgentSessionRecord) => string | undefined
  hostAccountSelection: (
    provider: OrderedAccountProvider
  ) => ReturnType<RuntimeAccountController['hostAccountSelection']>
  usageRateLimits: () => RateLimitService | null
  hasRecoveredAfter?: (
    provider: OrderedAccountProvider,
    key: string,
    since: number,
    now: number
  ) => boolean
  structuredAgentLaunchEnv: (
    provider: OrderedAccountProvider,
    settings: AccountSwitchSettings
  ) => Record<string, string>
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome: (provider: OrderedAccountProvider) => Promise<AgentSessionAccountHome | null>
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  requireStore: () => {
    getSettings: () => AccountSwitchSettings
    onSettingsChanged?: RuntimeStore['onSettingsChanged']
    updateSettings?: (patch: AccountSwitchStatePatch) => void
    flushPendingOrThrowAsync: (opts: {
      drainToStableGeneration: boolean
      trackedOnly: boolean
    }) => Promise<void>
  }
  onAntigravityAccountSwitched: (
    change: AntigravityHostSwitch
  ) => Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>>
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
  let host = hostSelectionId('claude', deps.settings())
  let revision = 0
  deps.requireStore().onSettingsChanged?.((_updates, settings) => {
    const selected = hostSelectionId('claude', settings)
    if (selected !== host) {
      host = selected
      revision += 1
    }
  })
  const rec = (p: OrderedAccountProvider) =>
    deps.hasRecoveredAfter
      ? (k: string, s: number, now: number) => deps.hasRecoveredAfter!(p, k, s, now)
      : (k: string, s: number, now: number) =>
          roomReadingAt(deps.usageRateLimits()?.cachedAccountUsage(p, true), p, k, s, now) !==
          undefined
  const claudeTerminal = createClaudeAutomaticTerminalAdapter(
    terminalRuntime,
    () => revision,
    rec('claude')
  )
  const codexTerminal = createCodexAutomaticTerminalAdapter(terminalRuntime, rec('codex'))
  const agyTerminal = createAntigravityAutomaticTerminalAdapter(terminalRuntime)

  const claudeEnvironment = createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(deps.settings()),
    resolveAgentLaunchEnv: () => deps.structuredAgentLaunchEnv('claude', deps.settings())
  })

  const managedAdapter = (
    provider: OrderedAccountProvider,
    label: string
  ): AutomaticSwitchAdapter => {
    const terminal = provider === 'claude' ? claudeTerminal : codexTerminal
    const otherSavedAccount = createOtherSavedAccountCheck(provider)
    let inFlightSwitch: Promise<void> | null = null
    const { settings, usageRateLimits } = deps
    const targetHold = switchTargetHold(provider, settings, usageRateLimits, terminal.hostAccount)
    return {
      provider,
      targetHold,
      liveAccount: targetHold.liveAccount,
      label,
      ...managedSwitchHistory(provider, deps.settings, deps.usageRateLimits),
      idle: () => deps.hostAccountSelection(provider)?.accountMutationIdle() ?? true,
      stateKey: () => deps.stateKey(provider),
      cooldownKeys: (now) => deps.cooldownKeys(provider, now),
      hasOtherAccount: () => otherSavedAccount(deps.settings()),
      ...onwardAdapterMethods(provider, deps.settings),
      ...(terminal ? { terminal } : {}),
      ...(provider === 'codex'
        ? {
            advanceBlockedSelectionForResume: (input) =>
              runAdvanceBlockedCodexSelectionForResume(input, {
                getInFlight: () => inFlightSwitch,
                setInFlight: (flight) => {
                  inFlightSwitch = flight
                },
                settings: deps.settings,
                saveState: (patch) => deps.requireStore().updateSettings?.(patch),
                usageRateLimits: deps.usageRateLimits,
                structuredAgentLaunchEnv: (s) => deps.structuredAgentLaunchEnv('codex', s),
                selection: () => deps.hostAccountSelection('codex')
              })
          }
        : {}),
      switch: async (input) => {
        if (inFlightSwitch) {
          await withTimeoutResult(inFlightSwitch, 15_000)
          return input.stop?.('waiting')
        }
        const selection = deps.hostAccountSelection(provider)
        if (!selection?.accountMutationIdle()) {
          return input.stop?.(selection ? 'waiting' : 'could-not-check')
        }
        let releaseFlight!: () => void
        const flight = new Promise<void>((resolve) => {
          releaseFlight = resolve
        })
        inFlightSwitch = flight
        try {
          const store = deps.requireStore()
          const [
            { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit },
            { structuredSessionRecoveryOptions }
          ] = await Promise.all([
            import('../../../providers/accounts/automatic-account-switch'),
            import('../lifecycle/structured-session-recovery-options')
          ])
          return await switchAccountAfterLimit(
            { ...input, provider },
            {
              lane: MANAGED_ACCOUNT_LANES[provider],
              settings: deps.settings,
              saveState: (patch) => {
                store.updateSettings?.(patch)
              },
              rateLimits: deps.usageRateLimits(),
              hasRecoveredAfter: deps.hasRecoveredAfter
                ? (k: string, s: number, now: number) =>
                    deps.hasRecoveredAfter!(provider, k, s, now)
                : undefined,
              markSignedOut: (id, signedOutAt) => selection.markAccountSignedOut(id, signedOutAt),
              now: Date.now,
              launchEnv: () => ({
                ...process.env,
                ...deps.structuredAgentLaunchEnv(provider, deps.settings())
              }),
              usesNonSubscriptionAuth: async (home) => {
                const env = await claudeEnvironment.resolveAgentEnvironment('claude', 'no-refresh')
                return claudeUsesNonSubscriptionAuth(
                  home,
                  withClaudeConfigDirEnv(withoutInheritedClaudeConfigDir(env), home)
                )
              },
              launchHome: deps.launchHome,
              hostLaunchHome: () => deps.hostLaunchHome(provider),
              transcript: async (record, env, assertCurrent) => {
                const cache = transcripts.get(record) ?? {}
                transcripts.set(record, cache)
                const recovery = await structuredSessionRecoveryOptions(record, env, {
                  cache,
                  resolveWorkspacePath: deps.resolveWorkspacePath,
                  assertCurrent
                })
                return recovery.transcriptPath
              },
              canPrepare: selection.accountMutationIdle,
              select: (id, beforeCommit) => selection.selectHostAccountIfIdle(id, beforeCommit)
            }
          )
        } finally {
          if (inFlightSwitch === flight) {
            inFlightSwitch = null
          }
          releaseFlight()
        }
      }
    }
  }

  const antigravityAdapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    targetHold: switchTargetHold('antigravity', deps.settings, deps.usageRateLimits),
    after: () =>
      deps.isAgyHost() ? automaticAccountSwitchAfter(deps.settings(), 'antigravity') : Infinity,
    idle: () => true,
    stateKey: () =>
      deps.stateKey(
        'antigravity',
        `:${antigravityChatSignIn.get().revision}:${AGY_HOST_SELECTION.rosterKey()}`
      ),
    cooldownKeys: (now) => deps.cooldownKeys('antigravity', now),
    ...onwardAdapterMethods('antigravity', deps.settings, deps.launchAccountId),
    terminal: agyTerminal,
    followHostMove: followAgyHostMove(deps, AGY_HOST_SELECTION.target),
    switch: async (input) => {
      const store = deps.requireStore()
      if (
        !(await (deps.isAgyHostReady ? deps.isAgyHostReady() : deps.isAgyHost())) ||
        !store.updateSettings
      ) {
        return input.stop?.('could-not-check')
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
          store.updateSettings?.(patch)
        },
        flushState: () =>
          store.flushPendingOrThrowAsync({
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
      saveState: (patch) => deps.requireStore().updateSettings?.(patch),
      service: getManagedDataAccountService,
      stateKey: (_now, extra) => deps.stateKey(provider, extra),
      cooldownKeys: (now) => deps.cooldownKeys(provider, now),
      now: Date.now
    })

  // OpenCode and OpenCode 2 share one profile pool, so one adapter decides both.
  const openCode = dataAdapter('opencode', 'OpenCode')
  const devin = dataAdapter('devin', 'Devin')
  const muse = dataAdapter('muse', 'Muse')
  onProfileSignIn((provider, id, signedIn) => {
    const adapter = provider === 'opencode' ? openCode : provider === 'devin' ? devin : muse
    if (signedIn) {
      adapter.signedIn(id)
    } else {
      void adapter.hopAfterSignOut(id).catch(() => {})
    }
  })
  return new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    ...[
      managedAdapter('claude', 'Claude'),
      managedAdapter('codex', 'Codex'),
      antigravityAdapter
    ].map((adapter) => [adapter.provider, adapter] as const),
    ['opencode', openCode],
    ['opencode2', openCode],
    ['devin', devin],
    ['muse', muse]
  ])
}
