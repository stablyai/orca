import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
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

export type HostAutomaticSwitchAdapterDeps = {
  settings: () => AccountSwitchSettings
  isAgyHost: () => boolean
  stateKey: (provider: AutomaticAccountSwitchProvider, now: number, extra?: string) => string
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
  terminalRuntime: AutomaticTerminalRuntime
}

export function createHostAutomaticSwitchAdapters(
  deps: HostAutomaticSwitchAdapterDeps
): ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter> {
  const transcripts = new WeakMap<AgentSessionRecord, RecoveryContextCache>()
  const paneMover = deps.paneMover ?? new AutomaticPaneMover(deps.paneMove)
  const claudeTerminal = createClaudeAutomaticTerminalAdapter(deps.terminalRuntime)
  const agyTerminal = createAntigravityAutomaticTerminalAdapter(deps.terminalRuntime)

  const managedAdapter = (
    provider: OrderedAccountProvider,
    label: string
  ): AutomaticSwitchAdapter => {
    const terminal = provider === 'claude' ? claudeTerminal : undefined
    let inFlightSwitch: Promise<unknown> | null = null
    return {
      provider,
      label,
      after: () => automaticAccountSwitchAfter(deps.settings(), provider),
      idle: () => deps.hostAccountSelection(provider)?.accountMutationIdle() ?? true,
      stateKey: (now) => deps.stateKey(provider, now),
      ...(terminal ? { terminal } : {}),
      switch: async (input) => {
        const selection = deps.hostAccountSelection(provider)
        if (!selection?.accountMutationIdle()) {
          if (inFlightSwitch) {
            await inFlightSwitch.catch(() => {})
          }
          return
        }
        const store = deps.requireStore()
        const [
          { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit },
          { structuredSessionRecoveryOptions }
        ] = await Promise.all([
          import('../../../providers/accounts/automatic-account-switch'),
          import('../lifecycle/structured-session-recovery-options')
        ])
        const run = switchAccountAfterLimit(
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
            select: async (id, beforeCommit) => {
              const fromAccountId = terminal?.hostAccount()
              const moved = await selection.selectHostAccountIfIdle(id, beforeCommit)
              if (moved?.activeAccountId === id && terminal) {
                if (provider === 'claude') {
                  deps.onAutomaticClaudeAccountSelected()
                }
                const limitedPaneKeys = new Set(
                  input.cuts.flatMap((c) =>
                    c.subject?.kind === 'terminal' ? [c.subject.paneKey] : []
                  )
                )
                void paneMover.moveAfterSwitch(
                  provider,
                  terminal,
                  fromAccountId,
                  limitedPaneKeys.size > 0 ? { limitedPaneKeys } : undefined
                )
              }
              return moved
            }
          }
        )
        inFlightSwitch = run
        try {
          return await run
        } finally {
          if (inFlightSwitch === run) {
            inFlightSwitch = null
          }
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
    holdsAcquire: true,
    terminal: agyTerminal,
    switch: async (input) => {
      const store = deps.requireStore()
      if (!deps.isAgyHost() || !store.flushPendingOrThrowAsync || !store.updateSettings) {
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
        const limitedPaneKeys = new Set(
          input.cuts.flatMap((c) => (c.subject?.kind === 'terminal' ? [c.subject.paneKey] : []))
        )
        void paneMover.moveAfterSwitch('antigravity', agyTerminal, switchedFrom, {
          ...(limitedPaneKeys.size > 0 ? { limitedPaneKeys } : {}),
          movedToLabel: outcome.movedTo
        })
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
