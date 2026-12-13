import { matchesAppQuery } from '@/components/bots/apps/bot-app-catalog'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botToolUrlOrigin } from '../../../../../shared/bot-tools'

export function matchesMcpServer(
  query: string,
  name: string,
  url?: string | null,
  title = ''
): boolean {
  // Never search URL credentials, query parameters, fragments or command arguments.
  const address = url && URL.parse(url)
  if (!url || !address || (address.protocol !== 'https:' && address.protocol !== 'http:')) {
    return matchesAppQuery(query, name, title)
  }
  // URL normalizes Unicode hosts and paths, but Settings displays the configured spelling.
  const path = /^https?:\/\/[^/?#\\]*(\/[^?#]*)/i.exec(url)?.[1] ?? address.pathname
  return matchesAppQuery(
    query,
    name,
    title,
    address.origin + address.pathname,
    botToolUrlOrigin(url) + path
  )
}

export function McpServerSearch({
  query,
  onChange,
  compact
}: {
  query: string
  onChange: (query: string) => void
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('settings.mcpServers.catalog.search', 'Search servers')
  return (
    <Input
      type="search"
      density={compact ? 'compact' : 'default'}
      aria-label={label}
      placeholder={label}
      value={query}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && query) {
          event.preventDefault()
          event.stopPropagation()
          onChange('')
        }
      }}
    />
  )
}
