import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchComparableSettings
} from '../../../providers/accounts/host-account-mutation-queue'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { restartIdleAgyChats } from '../../rpc/methods/accounts/antigravity-chat-backend'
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

type AccountSettings = AccountSwitchComparableSettings

/** A reading source replaced, never mutated, when it changes; its identity is its version. */
type WitnessedReadingSource = NonNullable<ReturnType<RateLimitService['usageReadingAccount']>>

export type UsageLimitAccountSourceDeps = {
  rateLimits: () => Pick<
    RateLimitService,
    'usageReadingAccount' | 'usageReading' | 'requestUsageReading'
  > | null
  /** Replaced, never mutated, on every write; witnessed by provider-relevant fields only. */
  settings: () => AccountSettings
  /** The cached login-shell capture launches start from; never starts a shell. */
  shellEnvironment: () => Promise<NodeJS.ProcessEnv>
  /** Moves whenever that capture is replaced. */
  shellEnvironmentRevision: () => number
  /** The user's and the host account's Claude overlay, as a launch lays it over the base. */
  claudeLaunchEnv: (settings: AccountSettings) => Record<string, string>
  processEnvironment?: NodeJS.ProcessEnv
}

function sameProviderAccountSettings(
  provider: AutomaticAccountSwitchProvider,
  before: AccountSettings,
  latest: AccountSettings
): boolean {
  return (
    sameAutomaticSwitchSettings(provider, before, latest) &&
    (provider !== 'claude' ||
      (before.nativeChatInheritShellEnvironment === latest.nativeChatInheritShellEnvironment &&
        before.nativeChatShellEnvironmentVariables === latest.nativeChatShellEnvironmentVariables))
  )
}

/** The account a chat would launch on and its polled usage, with a synchronous witness of every
 *  source that decides it: the provider-relevant settings, the cached shell capture, and the
 *  reading's source. An attribution counts only while the witness it was computed under still holds. */
export function usageLimitAccountSources(deps: UsageLimitAccountSourceDeps): {
  accountWitness: (provider: string) => string
  accountUsage: AccountUsageReader
} {
  const readingIds = new WeakMap<WitnessedReadingSource, number>()
  let nextReadingId = 0
  const readingIdOf = (source: WitnessedReadingSource | null | undefined): number => {
    if (!source) {
      return 0
    }
    let id = readingIds.get(source)
    if (id === undefined) {
      id = ++nextReadingId
      readingIds.set(source, id)
    }
    return id
  }
  const settingsVersions = new Map<
    AutomaticAccountSwitchProvider,
    { settings: AccountSettings; version: number }
  >()
  const settingsVersion = (provider: string): number => {
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity') {
      return 0
    }
    const current = deps.settings()
    const prior = settingsVersions.get(provider)
    if (prior && sameProviderAccountSettings(provider, prior.settings, current)) {
      prior.settings = current
      return prior.version
    }
    const version = (prior?.version ?? 0) + 1
    settingsVersions.set(provider, { settings: current, version })
    return version
  }
  const readingSource = (provider: string) =>
    provider === 'claude' || provider === 'codex'
      ? deps.rateLimits()?.usageReadingAccount(provider)
      : null
  return {
    accountWitness: (provider) =>
      `${settingsVersion(provider)}:${deps.shellEnvironmentRevision()}:${readingIdOf(readingSource(provider))}`,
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
/** agy's saved accounts and sign-in methods share one home, so a hold reads which one starts now. */
export function withSavedAccounts(
  sources: ReturnType<typeof usageLimitAccountSources>,
  readAntigravityChatAuth: () => unknown
) {
  const { witness, ...accounts } = agyUsageLimitAccounts(readAntigravityChatAuth, {
    onDirectLoginChanged: () => restartIdleAgyChats({ runtime: 'host' })
  })
  return {
    ...sources,
    ...accounts,
    accountWitness: (provider: string) => sources.accountWitness(provider) + witness(provider)
  }
}
