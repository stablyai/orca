import type { ComponentProps } from 'react'
import { Laptop, Server } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../ui/hover-card'

/** The server's name inside a sentence; unloaded servers have no name to show. */
export function settingsHostSentenceName(hostName: string | null, t: Translate): string {
  return hostName?.trim() || t('components.settings.hostScope.aRemoteServer', 'a remote server')
}

/** A computer's icon and name in a pill. `here`: it is this computer. */
export function HostNameBadge({
  name,
  here = false,
  ...props
}: { name: string; here?: boolean } & Omit<
  ComponentProps<typeof Badge>,
  'variant' | 'className' | 'children'
>): React.JSX.Element {
  const Icon = here ? Laptop : Server
  return (
    <Badge {...props} variant="hostContext" className="min-w-0 max-w-48 shrink">
      <Icon className="shrink-0" />
      <span className="truncate">{name}</span>
    </Badge>
  )
}

// Stands in for the name while a sentence is translated: the sentence can contain the name itself.
const HOST_NAME_PLACE = '\u0000'

/** `line` with the computer's name as a badge; the word before it stays with the badge when the line wraps. */
export function hostNameLine(
  line: (name: { host: string }) => string,
  name: string,
  here = false
): React.JSX.Element {
  const [before, after] = line({ host: HOST_NAME_PLACE }).split(HOST_NAME_PLACE)
  const words = before.trimEnd()
  const lastWord = words.lastIndexOf(' ') + 1
  return (
    <span>
      {words.slice(0, lastWord)}
      <span className="inline-flex max-w-full items-center gap-1">
        {words.slice(lastWord)}
        <HostNameBadge name={name} title={name} here={here} />
      </span>
      {after}
    </span>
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
