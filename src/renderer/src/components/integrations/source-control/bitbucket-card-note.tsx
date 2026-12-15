import { CircleHelp } from 'lucide-react'
import { useState } from 'react'
import type { BitbucketStatus } from './integrations-pane-status'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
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
              'Bitbucket credentials are configured but could not authenticate. Check the token and repository permissions, then restart Orca if environment variables changed.'
            )}
      </p>
    )
  }
  return null
}

/** Why Edit credentials is missing while ORCA_BITBUCKET_* variables supply the login. */
export function BitbucketEnvHelp(): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('components.integrations.bitbucket.envSource', 'Environment variables')}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onPointerEnter={() => setOpen(true)}
          onPointerLeave={() => setOpen(false)}
        >
          <CircleHelp className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        className="max-w-[260px] px-3 py-2 text-xs leading-5 text-pretty"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {t(
          'components.settings.bitbucket.credentials.dialog.environmentManagedLine',
          'Set by ORCA_BITBUCKET_* environment variables. Unset them to save one here.'
        )}
      </PopoverContent>
    </Popover>
  )
}
