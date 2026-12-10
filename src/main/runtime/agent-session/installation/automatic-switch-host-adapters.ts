import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { modelUsageWindow } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'
import { antigravityChatSignIn } from '../../../antigravity/antigravity-chat-account'
import { liveProviderAccountHomes } from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-switch'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  AccountSwitchSettings,
  AccountSwitchStatePatch
} from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { readingAtCap } from '../../../providers/accounts/account-cooldown-hold'
import { onwardAdapterMethods } from '../../../providers/accounts/automatic-switch-onward'
import { switchModelFallbackMarker } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-switch-model-fallback'
import type { AntigravityAccountSelectResult } from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { RuntimeAccountController } from '../environment/runtime-account-controller'
import { resolveHostStructuredAgentLaunchEnvironment } from '../launch/structured-agent-launch-support'
import type { RecoveryContextCache } from '../lifecycle/structured-session-recovery-options'
import type { AntigravityHostSwitch } from '../../session-lifecycle/projection/antigravity-running-pane-account-move'
import {
  AutomaticPaneMover,
  type AutomaticPaneMoveDeps
} from '../../session-lifecycle/projection/automatic-pane-move'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from '../../session-lifecycle/projection/automatic-terminal-adapters'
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
  fallbackModel: (record: AgentSessionRecord) => string | undefined
  requireStore: () => {
    getSettings: () => AccountSwitchSettings
    updateSettings?: (patch: AccountSwitchStatePatch) => void
    flushPendingOrThrowAsync?: (opts: {
      drainToStableGeneration: boolean
      trackedOnly: boolean
    }) => Promise<void>
  }
  onAntigravityAccountSwitched: (
    change: AntigravityHostSwitch
  ) => Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>>
  onAutomaticClaudeAccountSelected: () => void
  paneMover?: AutomaticPaneMover
  paneMove: AutomaticPaneMoveDeps
  terminalRuntime: AutomaticTerminalRuntime & CodexAutomaticTerminalRuntime
}

const hostReading = (
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null
) =>
  (observations &&
    getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })) ??
  null

export function createHostAutomaticSwitchAdapters(
  deps: HostAutomaticSwitchAdapterDeps
): ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter> {
  const transcripts = new WeakMap<AgentSessionRecord, RecoveryContextCache>()
  const paneMover = deps.paneMover ?? new AutomaticPaneMover(deps.paneMove)
  const claude = createClaudeAutomaticTerminalAdapter(deps.terminalRuntime)
  const claudeTerminal: typeof claude = {
    ...claude,
    limitAhead: (row, now) =>
      readingAtCap(
        hostReading(
          deps.usageRateLimits()?.cachedAccountUsage('claude', true),
          claude.hostAccount()
        ),
        modelUsageWindow('claude', row.model),
        now
      )
  }
  const codexTerminal = createCodexAutomaticTerminalAdapter(deps.terminalRuntime)
  const agyTerminal = createAntigravityAutomaticTerminalAdapter(deps.terminalRuntime)
  const markModelFallback = switchModelFallbackMarker(getStructuredAgentSessionHost)

  const managedAdapter = (
    provider: OrderedAccountProvider,
    label: string
  ): AutomaticSwitchAdapter => {
    const terminal = provider === 'claude' ? claudeTerminal : codexTerminal
    let inFlightSwitch: Promise<void> | null = null
    return {
      provider,
      label,
      after: () => automaticAccountSwitchAfter(deps.settings(), provider),
      idle: () => deps.hostAccountSelection(provider)?.accountMutationIdle() ?? true,
      stateKey: (now) => deps.stateKey(provider, now),
      ...onwardAdapterMethods(provider, deps.settings),
      ...(terminal ? { terminal } : {}),
      switch: async (input) => {
        if (inFlightSwitch) {
          await inFlightSwitch
          return
        }
        const selection = deps.hostAccountSelection(provider)
        if (!selection?.accountMutationIdle()) {
          return
        }
        void markModelFallback.settle()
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
              liveAccountHomes: () =>
                liveProviderAccountHomes(getStructuredAgentSessionHost(), provider),
              markSignedOut: (id, signedOutAt) => selection.markAccountSignedOut(id, signedOutAt),
              now: Date.now,
              launchEnv: () => ({
                ...process.env,
                ...deps.structuredAgentLaunchEnv(provider, deps.settings())
              }),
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
              modelFallback: {
                of: deps.fallbackModel,
                mark: markModelFallback,
                holds: markModelFallback.holds
              },
              select: async (id, beforeCommit) => {
                const fromAccountId = terminal?.hostAccount()
                const moved = await selection.selectHostAccountIfIdle(id, beforeCommit)
                if (moved?.activeAccountId === id && terminal) {
                  if (provider === 'claude') {
                    deps.onAutomaticClaudeAccountSelected()
                  }
                  void paneMover.moveAfterSwitch(provider, terminal, fromAccountId)
                }
                return moved
              }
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
      let switchedFrom: string | null | undefined = agyTerminal.hostAccount() ?? undefined
      const outcome = await switchAntigravityAfterLimit(input, {
        runtime: {
          requireStore: () => store,
          getUsageRateLimits: () => rateLimits,
          onAntigravityAccountSwitched: (change) => {
            if (change.to !== null && change.from !== null) {
              switchedFrom = change.from
            }
            return deps.onAntigravityAccountSwitched(change)
          }
        },
        settings: deps.settings,
        saveState: (patch) => {
          store.updateSettings?.(patch)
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
      if (outcome && 'movedTo' in outcome && outcome.movedTo !== undefined) {
        void paneMover.moveAfterSwitch('antigravity', agyTerminal, switchedFrom)
      }
      return outcome
    }
  }

  return new Map(
    [managedAdapter('claude', 'Claude'), managedAdapter('codex', 'Codex'), antigravityAdapter].map(
      (adapter) => [adapter.provider, adapter]
    )
  )
}
