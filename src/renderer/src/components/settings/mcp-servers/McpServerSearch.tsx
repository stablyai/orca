import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

export function matchesMcpServer(term: string, name: string, url?: string | null): boolean {
  if (name.toLowerCase().includes(term)) {
    return true
  }
  // Never search URL credentials, query parameters or fragments.
  const address = url && URL.parse(url)
  return (
    !!address &&
    (address.protocol === 'https:' || address.protocol === 'http:') &&
    (address.origin + address.pathname).toLowerCase().includes(term)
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
    />
  )
}
