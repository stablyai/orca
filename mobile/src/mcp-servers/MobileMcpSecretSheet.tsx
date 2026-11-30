// Re-enter a header or environment value for an unreadable server, saving via mcpServers.update.
import type { BotToolDetails, BotToolInput } from '../../../src/shared/bot-tools'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

export function buildRecoveredSecretConfig(
  server: PhoneMcpServer,
  details: BotToolDetails,
  rawKey: string,
  value: string
): BotToolInput {
  const trimmedKey = rawKey.trim()
  const trimmedValue = value.trim()
  const detailsServer = details.server
  if ('url' in detailsServer) {
    const prefix = mcpCatalogEntryOf(server)?.headers?.find(
      (header) => header.key.toLowerCase() === trimmedKey.toLowerCase()
    )?.value
    const resolvedValue =
      prefix && trimmedValue !== '' && !/\s/.test(trimmedValue) ? `${prefix}${trimmedValue}` : value
    const kept = detailsServer.headers
      .filter((header) => header.key.toLowerCase() !== trimmedKey.toLowerCase())
      .map((header) => ({ key: header.key, keep: true as const }))
    return {
      name: detailsServer.name,
      url: detailsServer.url,
      transport: 'http',
      headers: [...kept, { key: trimmedKey, value: resolvedValue }]
    }
  }
  const kept = detailsServer.env
    .filter((entry) => entry.key !== trimmedKey)
    .map((entry) => ({ key: entry.key, keep: true as const }))
  return {
    name: detailsServer.name,
    command: detailsServer.command,
    args: detailsServer.args,
    env: [...kept, { key: trimmedKey, value }]
  }
}

export function MobileMcpSecretSheet(props: {
  server: PhoneMcpServer
  details: BotToolDetails | null
  initialKey: string | null
  onClose: () => void
  onSave: (config: BotToolInput) => void
}) {
  const t = useMobileTranslation()
  const isHttp = props.details !== null && 'url' in props.details.server
  return (
    <BottomDrawer visible={props.initialKey !== null} onClose={props.onClose}>
      {props.initialKey !== null && props.details ? (
        <MobileBotToolValuePage
          title={
            isHttp
              ? t('mcpServers.header', 'Header')
              : t('mcpServers.envVar', 'Environment variable')
          }
          initial={[props.initialKey, '']}
          fields={([currentKey]) => {
            const matchedPrefix = isHttp
              ? mcpCatalogEntryOf(props.server)?.headers?.find(
                  (header) => header.key.toLowerCase() === currentKey.trim().toLowerCase()
                )?.value
              : undefined
            return [
              {
                label: isHttp
                  ? t('mcpServers.headerName', 'Name')
                  : t('mcpServers.envName', 'Name'),
                required: true,
                maxLength: 256
              },
              {
                label: isHttp
                  ? t('mcpServers.headerValue', 'Value')
                  : t('mcpServers.envValue', 'Value'),
                placeholder: matchedPrefix
                  ? t('mcpServers.headerTokenPlaceholder', 'Paste token ({{prefix}} added)', {
                      prefix: matchedPrefix.trim()
                    })
                  : undefined,
                secret: true,
                required: true,
                maxLength: 4096
              }
            ]
          }}
          onCancel={props.onClose}
          onDone={([key, value]) => {
            if (!props.details) {
              return
            }
            props.onSave(buildRecoveredSecretConfig(props.server, props.details, key, value))
          }}
        />
      ) : null}
    </BottomDrawer>
  )
}
