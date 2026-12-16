import type { Translate } from '@/i18n/use-translate'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

export function relayedCookieClearWarning(
  environmentId: string | null,
  t: Translate
): string | null {
  return parseRelayedWslHostEnvironmentId(environmentId)
    ? t(
        'browser.profileCookieClear.relayWarning',
        'Pages streamed from the paired Windows computer keep their cookies and may stay signed in.'
      )
    : null
}
