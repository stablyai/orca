import { Server } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../ui/hover-card'

/** The server's name inside a sentence; unloaded servers have no name to show. */
export function settingsHostSentenceName(hostName: string | null, t: Translate): string {
  return hostName?.trim() || t('components.settings.hostScope.aRemoteServer', 'a remote server')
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
        <Badge
          variant="hostContext"
          tabIndex={0}
          // Hover cards are not announced, so screen readers get the lines from here.
          aria-description={lines.join(' ')}
          className="min-w-0 max-w-48 shrink outline-none"
        >
          <Server className="shrink-0" />
          <span className="truncate">
            {hostName?.trim() ||
              t(
                'auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed',
                'Remote server'
              )}
          </span>
        </Badge>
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
