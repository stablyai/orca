import type { Translate } from '@/i18n/use-translate'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function cliLoginHint(
  provider: 'claude' | 'codex',
  model: Pick<
    AccountsPaneSectionModel,
    'accountRuntime' | 'accountRuntimeSentenceLabel' | 'isRemoteAccountScope'
  >,
  t: Translate
): string {
  const agent = getProviderDisplayName(provider)
  return !model.isRemoteAccountScope && model.accountRuntime.runtime === 'host'
    ? t(
        'accounts.cliLogin.foundHere',
        'The {{agent}} CLI account found on your system. Automatic switching only uses accounts saved in Orca.',
        { agent }
      )
    : t(
        'accounts.cliLogin.foundOnHost',
        'The {{agent}} CLI account found on {{host}}. Automatic switching only uses accounts saved in Orca.',
        { agent, host: model.accountRuntimeSentenceLabel }
      )
}
