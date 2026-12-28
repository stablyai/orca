import React, { useState } from 'react'
import { Wrench } from 'lucide-react'
import { isSafeBotToolServerIcon } from '#shared/bot-tools'
import { BotAppBrandLogo } from './BotAppBrandLogo'
import { BotAppLogo } from './BotAppRow'
import { botAppLogoSource } from './bot-app-logo-source'

/**
 * A tool's or app's tile: its built-in brand or Composio logo first, else a host-validated inline
 * icon from the MCP server's `initialize` metadata, else the generic tool icon.
 */
export function BotToolLogo({
  name,
  detail,
  serverIcon,
  size = 'md'
}: {
  /** The tool's name on the bot, or an app's name or slug. */
  name: string
  /** The tool's server URL, whose host can name the app. */
  detail?: string
  /** Host-fetched inline `data:image/...` icon from MCP `serverInfo.icons`. */
  serverIcon?: string
  /** lg: a server page's header. */
  size?: 'sm' | 'md' | 'lg'
}): React.JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const source = botAppLogoSource(name, detail)
  if (source?.kind === 'brand') {
    return <BotAppBrandLogo app={{ id: source.id }} size={size} />
  }
  if (source?.kind === 'composio') {
    return <BotAppLogo slug={source.slug} size={size} />
  }
  const safeServerIcon =
    serverIcon && failedSrc !== serverIcon && isSafeBotToolServerIcon(serverIcon)
      ? serverIcon
      : null
  if (safeServerIcon) {
    return (
      <BotAppLogo
        logo={safeServerIcon}
        size={size}
        onImageError={() => setFailedSrc(safeServerIcon)}
      />
    )
  }
  return (
    <BotAppLogo
      plain
      size={size}
      icon={<Wrench className={size === 'sm' ? 'size-3' : size === 'lg' ? 'size-5' : 'size-4'} />}
    />
  )
}
