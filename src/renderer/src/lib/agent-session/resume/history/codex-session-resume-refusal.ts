import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { codexSessionResumeOwnershipFromError } from '../../../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'
import { codexSessionResumeOwnerLabel } from './codex-session-resume-owner-label'

export function describeCodexSessionResumeRefusal(
  error: unknown,
  t: Translate = translate
): string | null {
  const ownership = codexSessionResumeOwnershipFromError(error)
  if (!ownership) {
    return null
  }
  const location = ownership.owner ? codexSessionResumeOwnerLabel(ownership.owner, t) : null
  const withLocation = (message: string): string =>
    location
      ? `${message} ${t('agentSessionResume.codex.ownerLocation', 'Location: {{location}}', { location })}`
      : message
  if (ownership.kind === 'existing') {
    return withLocation(
      t(
        'agentSessionResume.codex.existing',
        'This conversation is already open in Orca. Open its existing pane from Session History.'
      )
    )
  }
  switch (ownership.reason) {
    case 'busy':
      return withLocation(
        t(
          'agentSessionResume.codex.busy',
          'This conversation is still running in another Orca session. Wait for it to finish and retry.'
        )
      )
    case 'external':
      return withLocation(
        t(
          'agentSessionResume.codex.external',
          'This conversation is open in another application. Close it there and retry.'
        )
      )
    case 'release_timeout':
      return withLocation(
        t(
          'agentSessionResume.codex.releaseTimeout',
          'The previous Orca session has not released this conversation yet. Retry when it closes.'
        )
      )
    case 'unknown':
      return withLocation(
        t(
          'agentSessionResume.codex.unknown',
          'Orca could not verify who owns this conversation. Its saved session was kept. Retry to check again.'
        )
      )
  }
}
