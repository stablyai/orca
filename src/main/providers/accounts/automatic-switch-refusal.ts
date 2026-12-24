import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchStop
} from './automatic-switch-adapter'
import { translateAutomaticSwitchText as translate } from './automatic-switch-reason'

const ORCA_FAILURES: ReadonlySet<AutomaticSwitchStop> = new Set([
  'could-not-check',
  'timeout',
  'switch_failed'
])

/** Undefined stays silent: a wait, a person's own action, newer work or an unproven cause. */
export function automaticSwitchRefusalText(
  accountId: string | null | undefined,
  stopped: AutomaticSwitchStop | undefined,
  failed: boolean
): string | undefined {
  if (!failed && (stopped === 'waiting' || stopped === 'person_or_newer_work')) {
    return undefined
  }
  if (!failed && (stopped === 'external_login' || accountId?.startsWith('auth:'))) {
    return translate(
      'accounts.automaticSwitchReason.externalLogin',
      "This login can't switch accounts.",
      {}
    )
  }
  return failed || (stopped && ORCA_FAILURES.has(stopped))
    ? translate('accounts.automaticSwitchReason.switchFailed', "Couldn't switch accounts.", {})
    : undefined
}

/** The refusals of an unmoved batch; an onward chat keeps the note naming the account it moved to. */
export function automaticSwitchRefusals(
  result: AutomaticAccountSwitchResult | undefined,
  decided: readonly AutomaticAccountSwitchCut[],
  stopped: AutomaticSwitchStop | undefined,
  failed: boolean
): { cut: AutomaticAccountSwitchCut; text: string }[] {
  if (result && !('reasons' in result)) {
    return []
  }
  const explained = new Set(result?.reasons.map(({ cut }) => cut.id))
  return decided.flatMap((c) => {
    if (explained.has(c.id) || c.onward || c.cut.switchOnly || !c.record) {
      return []
    }
    const { accountId } = usageLimitCutLaunch(c.record, c.cut.fence, c.cut.launchAccount)
    const text = automaticSwitchRefusalText(accountId, stopped, failed)
    return text ? [{ cut: c, text }] : []
  })
}
