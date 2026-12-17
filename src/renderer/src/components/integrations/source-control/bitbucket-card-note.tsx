import { CircleHelp } from 'lucide-react'
import type { BitbucketStatus } from './integrations-pane-status'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'

export function BitbucketCardNote(props: {
  status: BitbucketStatus | 'unavailable'
  storedCredential: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (props.status === 'unavailable') {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.token.source.control.integration.cards.24ac1c69dc',
          'Bitbucket status is not available in this runtime yet.'
        )}
      </p>
    )
  }
  if (props.status === 'not-authenticated') {
    return (
      <p className="text-xs text-muted-foreground">
        {props.storedCredential
          ? t(
              'auto.components.settings.bitbucket.integration.card.storedAuthFailed',
              'The saved Bitbucket credential could not authenticate. Edit it, or check that the token still has pull request access.'
            )
          : t(
              'auto.components.settings.token.source.control.integration.cards.6154b02093',
              'Bitbucket credentials are configured but could not authenticate. Check the token and repository permissions, then restart Topo if environment variables changed.'
            )}
      </p>
    )
  }
  if (props.storedCredential) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.bitbucket.integration.card.storedCredential',
          'Saved in Topo on this machine. TOPO_BITBUCKET_* environment variables take precedence when set.'
        )}
      </p>
    )
  }
  return null
}

/** Why Edit credentials is missing while TOPO_BITBUCKET_* variables supply the login. */
export function BitbucketEnvHelp(): React.JSX.Element {
  const t = useTranslate()
  const text = t(
    'components.settings.bitbucket.credentials.dialog.environmentManagedLine',
    'Set by TOPO_BITBUCKET_* environment variables. Unset them to save one here.'
  )
  return (
    <HoverCard>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={t('components.integrations.bitbucket.envSource', 'Environment variables')}
          aria-description={text}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" variant="row-details" className="max-w-[260px]">
        {text}
      </HoverCardContent>
    </HoverCard>
  )
}
