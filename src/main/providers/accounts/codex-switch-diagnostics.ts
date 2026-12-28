import {
  defaultProviderAccountOrder,
  normalizeProviderAccountOrder
} from '#shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import type { AutomaticAccountSwitchSkip, AutomaticSwitchAdapter } from './automatic-switch-adapter'
import {
  automaticAccountSwitchReasonText,
  translateAutomaticSwitchText,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason,
  type ManagedAccountLane
} from './automatic-switch-reason'
import type { SkippedAccountCandidate } from './next-account-skip-log'

export type CodexCandidateExclusion = {
  position: number
  reason: SkippedAccountCandidate['reason']
}

export function withCodexSwitchDiagnostics(
  settings: AccountSwitchSettings,
  lane: ManagedAccountLane,
  reasonResult: (reason: AutomaticAccountSwitchSkipReason) => {
    reasons: readonly AutomaticAccountSwitchSkip[]
  }
) {
  return (
    reason: AutomaticAccountSwitchSkipReason,
    skipped?: readonly SkippedAccountCandidate[]
  ) => {
    const result = reasonResult(reason)
    if (lane.provider !== 'codex') {
      return result
    }
    const accounts = lane.accounts(settings) ?? []
    const id = lane.hostId(settings)
    const paused = readPausedAccountIds(settings, 'codex')
    const excluded =
      skipped ??
      accounts.flatMap((account): SkippedAccountCandidate[] => {
        const block = account.id === id ? undefined : switchDestinationBlock(account, paused)
        return block
          ? [{ id: account.id, reason: block === 'paused' ? 'paused' : 'otherRuntime' }]
          : []
      })
    return excluded.length > 0
      ? {
          ...result,
          codexCandidateExclusions: codexCandidateExclusions(
            normalizeProviderAccountOrder(
              defaultProviderAccountOrder(accounts),
              settings.providerAccountOrder?.codex
            ),
            excluded
          )
        }
      : result
  }
}

export function terminalAccountSwitchReasonText(
  reason: AutomaticAccountSwitchSkipReason,
  adapter: Pick<AutomaticSwitchAdapter, 'provider' | 'label'>,
  exclusions?: readonly CodexCandidateExclusion[]
): string {
  return withCodexCandidateExclusions(
    automaticAccountSwitchReasonText(reason, adapter),
    exclusions,
    translateAutomaticSwitchText
  )
}

type Translate = (key: string, fallback: string, values: Record<string, string>) => string

export function withCodexCandidateExclusions(
  text: string,
  exclusions: readonly CodexCandidateExclusion[] | undefined,
  t: Translate,
  keepSourceSignOut = false
): string {
  if (!exclusions?.length) {
    return text
  }
  const reasons = {
    paused: t('accounts.codex.switchDiagnostic.paused', 'paused', {}),
    notSignedIn: t('accounts.codex.switchDiagnostic.notSignedIn', 'sign-in required', {}),
    coolingDown: t(
      'accounts.codex.switchDiagnostic.cooldown',
      'usage exhausted or awaiting reset',
      {}
    ),
    couldNotCheck: t('accounts.codex.switchDiagnostic.unchecked', 'could not verify usage', {}),
    historyBlocked: t(
      'accounts.codex.switchDiagnostic.historyBlocked',
      'chat history unavailable',
      {}
    ),
    otherRuntime: t(
      'accounts.codex.switchDiagnostic.otherRuntime',
      'runs in another environment',
      {}
    ),
    sameAccount: t('accounts.codex.switchDiagnostic.sameAccount', 'same account location', {})
  }
  const items = exclusions.map(({ position, reason }) => `${position}. ${reasons[reason]}`)
  const allCoolingDown = exclusions.every(({ reason }) => reason === 'coolingDown')
  const lead =
    keepSourceSignOut || allCoolingDown
      ? text
      : t(
          'accounts.codex.switchDiagnostic.noReadyAccount',
          'No checked Codex account was ready to take over.',
          {}
        )
  return `${lead} ${t(
    'accounts.codex.switchDiagnostic.skipped',
    'Skipped saved Codex accounts (in saved order at the time): {{candidates}}.',
    { candidates: items.join(' · ') }
  )}`
}

// Chat notices can be synced or shared. Use the saved account's position at switch time.
export function codexCandidateExclusions(
  ordered: readonly { id: string }[],
  skipped: readonly SkippedAccountCandidate[]
): CodexCandidateExclusion[] {
  const reasons = new Map(skipped.map(({ id, reason }) => [id, reason]))
  return ordered.flatMap(({ id }, index) => {
    const reason = reasons.get(id)
    return reason ? [{ position: index + 1, reason }] : []
  })
}
