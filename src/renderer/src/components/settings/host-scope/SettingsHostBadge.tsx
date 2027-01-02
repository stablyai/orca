import type { ComponentProps, ComponentType } from 'react'
import { Server } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Badge } from '../../ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../ui/hover-card'

/** The server's name inside a sentence; unloaded servers have no name to show. */
export function settingsHostSentenceName(hostName: string | null, t: Translate): string {
  return hostName?.trim() || t('components.settings.hostScope.aRemoteServer', 'a remote server')
}

/** A computer's icon and name in a pill. `whole`: a long name wraps instead of being cut. */
export function HostNameBadge({
  name,
  icon: Icon = Server,
  whole = false,
  ...props
}: { name: string; icon?: ComponentType<{ className?: string }>; whole?: boolean } & Omit<
  ComponentProps<typeof Badge>,
  'variant' | 'className' | 'children'
>): React.JSX.Element {
  return (
    <Badge
      {...props}
      variant="hostContext"
      className={cn('min-w-0 shrink', whole ? 'max-w-full items-start' : 'max-w-48')}
    >
      <Icon className={cn('shrink-0', whole && 'mt-px')} />
      <span className={whole ? 'whitespace-normal wrap-anywhere' : 'truncate'}>{name}</span>
    </Badge>
  )
}

/** Names the server a pane heading is showing, with what that means on hover. */
export function SettingsHostBadge({
  hostName,
  lines
}: {
  hostName: string | null
  lines: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <HoverCard>
      <HoverCardTrigger asChild>
        <HostNameBadge
          tabIndex={0}
          // Hover cards are not announced, so screen readers get the lines from here.
          aria-description={lines.join(' ')}
          name={
            hostName?.trim() ||
            t(
              'auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed',
              'Remote server'
            )
          }
        />
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="start"
        variant="row-details"
        className="w-auto max-w-80"
      >
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </HoverCardContent>
    </HoverCard>
  )
}
