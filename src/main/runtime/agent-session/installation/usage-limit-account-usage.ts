import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-account-switch'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { normalizeProviderAccountOrder } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { sameAccountHome } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-route'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { UsageLimitAccountSwitching } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-types'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

type AccountUsageReader = NonNullable<
  NonNullable<StructuredAgentSessionHostDeps['usageLimitAutoContinue']>['accountUsage']
>

/** Orca's managed account behind a reading; a different login in the same home changes it. Null
 *  for System Default, where nothing on main names the login a reading saw. */
function readingIdentity(
  provider: 'claude' | 'codex',
  reading: { home: string; provenance: string },
  settings: Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>
): string | null {
  if (provider === 'claude') {
    const id = /^profile:([^:]+)$/.exec(reading.provenance)?.[1]
    const account = (settings.claudeManagedAccounts ?? []).find((candidate) => candidate.id === id)
    return account ? JSON.stringify([account.id, account.email, account.organizationUuid]) : null
  }
  const home = normalizeRuntimePathForComparison(reading.home)
  const account = (settings.codexManagedAccounts ?? []).find(
    (candidate) =>
      (candidate.managedHomeRuntime ?? 'host') === 'host' &&
      normalizeRuntimePathForComparison(candidate.managedHomePath) === home
  )
  return account ? JSON.stringify([account.id, account.email, account.providerAccountId]) : null
}

/** One comparable spelling per folder: `~`, dot segments and symlinks (`/var` → `/private/var`)
 *  name the same home. Comparison only; credential reads keep the raw spelling. Read afresh on
 *  each call, which the sweep makes once per account per pass, so a retargeted link is followed. */
async function canonicalHome(raw: string): Promise<string> {
  const expanded = /^~(?=$|[\\/])/.test(raw) ? join(homedir(), raw.slice(1)) : raw
  const absolute = resolve(expanded)
  return normalizeRuntimePathForComparison((await realpath(absolute).catch(() => null)) ?? absolute)
}

type AccountSettings = Partial<
  Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
    | 'agentDefaultEnv'
    | 'httpProxyUrl'
    | 'httpProxyBypassRules'
  >
>

/** A source replaced, never mutated, when it changes; its identity is its version. */
type WitnessedSource =
  | AccountSettings
  | NonNullable<ReturnType<RateLimitService['usageReadingAccount']>>

export type UsageLimitAccountSourceDeps = {
  rateLimits: () => Pick<
    RateLimitService,
    'usageReadingAccount' | 'usageReading' | 'requestUsageReading'
  > | null
  /** Replaced, never mutated, on every write, so its identity names the settings it holds. */
  settings: () => AccountSettings
  /** The cached login-shell capture launches start from; never starts a shell. */
  shellEnvironment: () => Promise<NodeJS.ProcessEnv>
  /** Moves whenever that capture is replaced. */
  shellEnvironmentRevision: () => number
  /** The user's and the host account's Claude overlay, as a launch lays it over the base. */
  claudeLaunchEnv: (settings: AccountSettings) => Record<string, string>
  processEnvironment?: NodeJS.ProcessEnv
}

/** The account a chat would launch on and its polled usage, with a synchronous witness of every
 *  source that decides it: the settings snapshot, the cached shell capture, and the reading's
 *  source. An attribution counts only while the witness it was computed under still holds. */
export function usageLimitAccountSources(deps: UsageLimitAccountSourceDeps): {
  accountWitness: (provider: string) => string
  accountUsage: AccountUsageReader
} {
  const ids = new WeakMap<WitnessedSource, number>()
  let nextId = 0
  const idOf = (source: WitnessedSource | null | undefined): number => {
    if (!source) {
      return 0
    }
    let id = ids.get(source)
    if (id === undefined) {
      id = ++nextId
      ids.set(source, id)
    }
    return id
  }
  const readingSource = (provider: string) =>
    provider === 'claude' || provider === 'codex'
      ? deps.rateLimits()?.usageReadingAccount(provider)
      : null
  return {
    accountWitness: (provider) =>
      `${idOf(deps.settings())}:${deps.shellEnvironmentRevision()}:${idOf(readingSource(provider))}`,
    accountUsage: async (provider, accountHome) => {
      const path = agentSessionAccountHomePath(accountHome)
      const service = deps.rateLimits()
      if ((provider !== 'claude' && provider !== 'codex') || !path || !service) {
        return undefined
      }
      const settings = deps.settings()
      const reading = service.usageReadingAccount(provider)
      const home = await canonicalHome(path)
      if (provider === 'claude') {
        // Billing follows the env a launch computes now, through the launch's own composition.
        const environment = createStructuredAgentEnvironmentResolvers({
          prewarm: false,
          resolveEnvironment: deps.shellEnvironment,
          resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings),
          resolveAgentLaunchEnv: () => deps.claudeLaunchEnv(settings),
          ...(deps.processEnvironment ? { processEnvironment: deps.processEnvironment } : {})
        })
        const env = await environment.resolveAgentEnvironment('claude')
        if (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => env[name]?.trim())) {
          return { scope: JSON.stringify([home, 'non-subscription']) }
        }
      }
      const scope = JSON.stringify([home, 'subscription'])
      if (!reading) {
        // No reading has said where it was taken yet (a headless start polls nothing on its own).
        return {
          scope,
          bootstrap: (notWithinMs) =>
            service.requestUsageReading(provider, notWithinMs === undefined ? {} : { notWithinMs })
        }
      }
      if ((await canonicalHome(reading.home)) !== home) {
        return { scope }
      }
      const identity = readingIdentity(provider, reading, settings)
      return {
        scope,
        account: {
          key: JSON.stringify([home, identity]),
          // Only while the reading still comes from the source this attribution saw.
          read: () =>
            service.usageReadingAccount(provider) === reading
              ? service.usageReading(provider)
              : null,
          refresh: (notWithinMs) =>
            service.requestUsageReading(provider, notWithinMs === undefined ? {} : { notWithinMs })
        }
      }
    }
  }
}

export function switchUsageEvidence(deps: {
  settings: RuntimeStore['getSettings']
  store: Pick<RuntimeStore, 'onSettingsChanged'>
  accounts: {
    usageRateLimits: () => Pick<
      RateLimitService,
      'onSwitchUsageChanged' | 'refreshSwitchUsage'
    > | null
    hostAccountSelection: (
      provider: 'claude' | 'codex'
    ) => { accountMutationIdle: () => boolean } | undefined
  }
  accountUsage: ReturnType<typeof usageLimitAccountSources>['accountUsage']
  isAntigravityHost: () => boolean
  resolveLaunchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
}): Pick<UsageLimitAccountSwitching, 'refreshSwitchUsage' | 'subscribeSwitchEvidence'> {
  return {
    subscribeSwitchEvidence: (changed) => {
      const stopUsage = deps.accounts.usageRateLimits()?.onSwitchUsageChanged(changed)
      const stopSettings = deps.store.onSettingsChanged?.((updates) => {
        if ('experimentalAccountSwitching' in updates || 'automaticAccountSwitching' in updates) {
          changed('antigravity')
          changed('claude')
          changed('codex')
        } else {
          if ('antigravityChatAuth' in updates) {
            changed('antigravity')
          }
          if (
            'providerAccountOrder' in updates ||
            'claudeManagedAccounts' in updates ||
            'activeClaudeManagedAccountIdsByRuntime' in updates ||
            'claudeOAuthUsageEnabled' in updates
          ) {
            changed('claude')
          }
          if (
            'providerAccountOrder' in updates ||
            'codexManagedAccounts' in updates ||
            'activeCodexManagedAccountIdsByRuntime' in updates
          ) {
            changed('codex')
          }
        }
      })
      return () => {
        stopUsage?.()
        stopSettings?.()
      }
    },
    refreshSwitchUsage: async (
      { provider, cuts, isCurrent, agyQuotaLaunch, commitAtCut },
      track
    ) => {
      const value = deps.settings()
      const rateLimits = deps.accounts.usageRateLimits()
      if (!rateLimits || !cuts.some(isCurrent)) {
        return
      }
      const readAtCut = async (
        trigger: (typeof cuts)[number],
        ids: readonly string[],
        selected: () => boolean
      ) => {
        const current = () => isCurrent(trigger) && deps.settings() === value && selected()
        let read: Promise<void> | undefined
        await commitAtCut(trigger, async () => {
          if (current()) {
            read = track(trigger, current, (signal) =>
              rateLimits.refreshSwitchUsage(provider, ids, current, signal)
            )
          }
        })
        await read
      }
      if (provider === 'antigravity') {
        if (!deps.isAntigravityHost() || !savedChatAuthIsPersonal(value.antigravityChatAuth)) {
          return
        }
        const id = await AGY_HOST_SELECTION.atLaunch()
        const trigger =
          id &&
          cuts.find(
            (cut) =>
              isCurrent(cut) &&
              cut.record.launchedAccount?.accountId === id &&
              agyQuotaLaunch?.(cut)
          )
        if (trigger) {
          await readAtCut(trigger, [], () => AGY_HOST_SELECTION.current() === id)
        }
        return
      }
      const selection = deps.accounts.hostAccountSelection(provider)
      if (!selection?.accountMutationIdle()) {
        return
      }
      const home = await deps.resolveLaunchHome(cuts[0].record)
      if (!home) {
        return
      }
      let trigger: AutomaticAccountSwitchCut | undefined
      for (const cut of cuts) {
        if (
          sameAccountHome(cut.home, home) &&
          isCurrent(cut) &&
          (!trigger || cut.cut.turnEndedAt > trigger.cut.turnEndedAt)
        ) {
          trigger = cut
        }
      }
      if (!trigger) {
        return
      }
      const scope = await deps.accountUsage(provider, home)
      if (!scope?.account && !scope?.bootstrap) {
        return
      }
      const reading = scope.account?.read()
      const now = Date.now()
      if (
        reading?.status === 'ok' &&
        reading.usageMetadata?.readingAccount?.runtime === 'host' &&
        reading.updatedAt >= Math.max(trigger.cut.turnEndedAt, now - STALE_THRESHOLD_MS) &&
        reading.updatedAt <= now &&
        subscriptionSpentUntil(reading, undefined, now) === undefined &&
        [reading.session, reading.weekly, reading.monthly].some(
          (window) =>
            window &&
            window.usedPercent < 100 &&
            (window.resetsAt === null || window.resetsAt > now)
        )
      ) {
        return
      }
      const id = (
        provider === 'claude' ? normalizeClaudeRuntimeSelection : normalizeCodexRuntimeSelection
      )(value).host
      const roster =
        provider === 'claude' ? value.claudeManagedAccounts : value.codexManagedAccounts
      const ids = normalizeProviderAccountOrder<{ id: string }>(
        (roster ?? []).filter(({ id: accountId }) => accountId !== id),
        value.providerAccountOrder?.[provider]
      ).map((account) => account.id)
      if (ids.length) {
        await readAtCut(trigger, ids, selection.accountMutationIdle)
      }
    }
  }
}
