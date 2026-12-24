import type { AutomaticSwitchStop } from './automatic-switch-adapter'
import { translateAutomaticSwitchText as translate } from './automatic-switch-reason'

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
  return failed ||
    stopped === 'could-not-check' ||
    stopped === 'timeout' ||
    stopped === 'switch_failed'
    ? translate('accounts.automaticSwitchReason.switchFailed', "Couldn't switch accounts.", {})
    : undefined
}
