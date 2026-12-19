import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import type { Translate } from '@/i18n/use-translate'

/** Why a settled listing failed, when the host said; a chat refusal or a running listing says more. */
export function agentLaunchCatalogListingFailure(
  catalog: AgentSessionModelCatalogResult,
  agent: string,
  t: Translate
): string | null {
  const failure = catalog.listingFailure
  if (catalog.unavailable || catalog.listingInProgress || failure?.reason !== 'commandExited') {
    return null
  }
  return failure.configured
    ? t(
        'agentPicker.catalogCommandExited',
        "{{agent}}'s Command exited with code {{code}} while listing models. Check it in Settings → Agents.",
        { agent, code: failure.exitCode }
      )
    : t(
        'agentPicker.catalogListingExited',
        '{{agent}} exited with code {{code}} while listing models.',
        { agent, code: failure.exitCode }
      )
}
