import type { Automation } from '../../../shared/automations/automation-definition'

/** An update's account fields: a value sets it, an empty string removes the stored field so the
 *  automation follows the host again, and an absent one leaves it as it was. */
export function applyAutomationAccountPatch(
  automation: Pick<Automation, 'account' | 'accountFallback'>,
  account: string | undefined,
  accountFallback: 'host' | '' | undefined
): void {
  if (account === '') {
    delete automation.account
  } else if (account !== undefined) {
    automation.account = account
  }
  if (accountFallback === '') {
    delete automation.accountFallback
  } else if (accountFallback !== undefined) {
    automation.accountFallback = accountFallback
  }
}
