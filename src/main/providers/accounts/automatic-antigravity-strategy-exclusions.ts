import {
  sameAntigravityAutoSwitchStrategy,
  type AntigravityAutoSwitchStrategy
} from '../../../shared/agent-accounts/antigravity/antigravity-account-switch-settings'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  formatHandledSwitchWalkEntry,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import {
  agyCooldownKey,
  agyQuotaGroupMatchesAutoSwitchStrategy,
  isAgyQuotaTrigger,
  readAgySwitchBackups,
  type AgyQuotaGroup
} from '../../antigravity/accounts/agy-quota-group'
import type { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/chat/antigravity-chat-sign-in'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import { isProvenChargeCut, type AutomaticAccountSwitchCut } from './automatic-switch-adapter'
import { boundedSwitchAwait } from './automatic-switch-onward'
import { recordAgySourceCooldowns } from './automatic-switch-source-recording'

export function sameAgySwitchSettings(
  baseline: AccountSwitchSettings,
  latest: AccountSwitchSettings
): boolean {
  return (
    !antigravitySignInHoldsNativeLogin() &&
    sameAutomaticSwitchSettings('antigravity', baseline, latest) &&
    sameAntigravityAutoSwitchStrategy(
      latest.antigravityAutoSwitchStrategy,
      baseline.antigravityAutoSwitchStrategy
    ) &&
    latest.antigravityChatAuth === baseline.antigravityChatAuth &&
    latest.nativeChatInheritShellEnvironment === baseline.nativeChatInheritShellEnvironment &&
    latest.nativeChatShellEnvironmentVariables === baseline.nativeChatShellEnvironmentVariables
  )
}

type ParsedAgyCut = {
  trigger: AutomaticAccountSwitchCut
  cutId: string
  source: string
  group: AgyQuotaGroup
}

export function partitionAgyCutsByStrategy<T extends ParsedAgyCut>(
  cuts: readonly T[],
  strategy: AntigravityAutoSwitchStrategy
): { included: T[]; excluded: T[] } {
  const included: T[] = []
  const excluded: T[] = []
  for (const entry of cuts) {
    if (
      isAgyQuotaTrigger(entry.trigger) &&
      !agyQuotaGroupMatchesAutoSwitchStrategy(entry.group, strategy)
    ) {
      excluded.push(entry)
    } else {
      included.push(entry)
    }
  }
  return { included, excluded }
}

/**
 * Records proven onward quota cooldowns and stops open onward walks for quota cuts excluded by the
 * configured Antigravity auto-switch strategy. Preserves the baseline strategy inside `settings`
 * so `stillValid()` detects any concurrent strategy change after flushing.
 */
export async function recordExcludedAgyOnwardCuts<T extends ParsedAgyCut>(args: {
  excluded: readonly T[]
  selectedAccountId: string
  accountIds: ReadonlySet<string>
  hostHome: AutomaticAccountSwitchCut['home']
  now: number
  deadlineAt: number
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  stillValid: () => boolean
  settings: AccountSwitchSettings
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  }
}): Promise<{ settings: AccountSwitchSettings; valid: boolean }> {
  let settings = args.settings
  for (const { trigger, cutId, source, group } of args.excluded) {
    const { home, onward } = trigger
    if (
      !onward ||
      source !== args.selectedAccountId ||
      !sameAccountHome(home, args.hostHome) ||
      !args.isCurrent(trigger)
    ) {
      continue
    }
    if (!args.stillValid()) {
      return { settings, valid: false }
    }
    const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
    const root = readHandledSwitchRoot(handled, cutId)
    const walkEntries =
      root.present && !root.stopped && !root.visited.has(source)
        ? [formatHandledSwitchWalkEntry(cutId, [source], true)]
        : []
    const resetAt =
      isAgyQuotaTrigger(trigger) && isProvenChargeCut(trigger) && args.accountIds.has(source)
        ? cutCooldownResetAt(
            { resetsAt: onward.resetsAt, turnEndedAt: onward.signedOutAt },
            args.now
          )
        : 0
    const cooldownKey =
      Number.isFinite(resetAt) && resetAt > args.now ? agyCooldownKey(source, group) : undefined
    if (!cooldownKey && walkEntries.length === 0) {
      continue
    }
    const nextState = nextAutomaticAccountSwitchState(
      args.deps.settings(),
      'antigravity',
      cooldownKey,
      cooldownKey ? resetAt : 0,
      walkEntries,
      args.now
    )
    const patch: AccountSwitchStatePatch = {
      ...(cooldownKey ? { accountCooldowns: nextState.accountCooldowns } : {}),
      ...(walkEntries.length > 0
        ? { automaticAccountSwitchHandledCuts: nextState.automaticAccountSwitchHandledCuts }
        : {})
    }
    args.deps.saveState(patch)
    settings = { ...settings, ...patch }
    await boundedSwitchAwait(args.deps.flushState(), args.deadlineAt, args.deps.now).catch(() => {})
    if (!args.stillValid()) {
      return { settings, valid: false }
    }
  }
  return { settings, valid: true }
}

/** Records root cooldowns for all cuts plus onward cooldowns/walk stops for strategy-excluded cuts. */
export async function recordAgySourceAndExcludedCuts<T extends ParsedAgyCut>(args: {
  allCuts: readonly T[]
  excluded: readonly T[]
  selectedAccountId: string
  accountIds: ReadonlySet<string>
  hostHome: AutomaticAccountSwitchCut['home']
  now: number
  deadlineAt: number
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  stillValid: () => boolean
  settings: AccountSwitchSettings
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  }
}): Promise<{ settings: AccountSwitchSettings; valid: boolean }> {
  const recorded = recordAgySourceCooldowns(
    args.allCuts,
    automaticAccountSwitchAfter(args.settings, 'antigravity'),
    args.now,
    args.accountIds,
    args.hostHome,
    args.isCurrent,
    args.deps
  )
  const settings = { ...args.settings, accountCooldowns: recorded.accountCooldowns }
  if (!args.excluded.length) {
    return { settings, valid: true }
  }
  return recordExcludedAgyOnwardCuts({
    excluded: args.excluded,
    selectedAccountId: args.selectedAccountId,
    accountIds: args.accountIds,
    hostHome: args.hostHome,
    now: args.now,
    deadlineAt: args.deadlineAt,
    isCurrent: args.isCurrent,
    stillValid: args.stillValid,
    settings,
    deps: args.deps
  })
}

export async function readAgySwitchSnapshotAndEnv(args: {
  service: AntigravityAccountService
  settings: AccountSwitchSettings
  now: number
  stillValid: () => boolean
  bound: <T>(p: Promise<T>) => Promise<T | undefined>
  launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
}) {
  const snapshot = await args.bound(
    args.service.runPromptFreeUsageOp(async ({ store, parseCredential }) =>
      readAgySwitchBackups(
        await store.read(),
        parseCredential,
        readPausedAccountIds(args.settings, 'antigravity'),
        args.now
      )
    )
  )
  return {
    snapshot,
    env:
      snapshot && args.stillValid()
        ? await args.bound(args.launchEnvironment(args.settings))
        : undefined
  }
}

/** Handles a batch where every eligible cut is excluded by the active auto-switch strategy. */
export async function recordExcludedOnlyAgyBatch<T extends ParsedAgyCut>(args: {
  excluded: readonly T[]
  readSnapshotAndEnv: () => Promise<{
    snapshot?: { selectedAccountId: string; accountIds: ReadonlySet<string> }
    env?: NodeJS.ProcessEnv
  }>
  now: number
  deadlineAt: number
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
  stillValid: () => boolean
  settings: AccountSwitchSettings
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  }
}): Promise<void> {
  if (!args.stillValid()) {
    return
  }
  const { snapshot, env } = await args.readSnapshotAndEnv().catch(() => ({
    snapshot: undefined,
    env: undefined
  }))
  if (!snapshot || !env || !args.stillValid()) {
    return
  }
  const hostHome = antigravityHostAccountHome(resolveAntigravityHostHome(env, process.platform))
  await recordAgySourceAndExcludedCuts({
    allCuts: args.excluded,
    excluded: args.excluded,
    selectedAccountId: snapshot.selectedAccountId,
    accountIds: snapshot.accountIds,
    hostHome,
    now: args.now,
    deadlineAt: args.deadlineAt,
    isCurrent: args.isCurrent,
    stillValid: args.stillValid,
    settings: args.settings,
    deps: args.deps
  })
}
