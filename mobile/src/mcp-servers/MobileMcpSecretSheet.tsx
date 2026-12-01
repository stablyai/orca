// Re-enter a header or environment value for an unreadable server, saving via mcpServers.update.
import type { BotToolDetails, BotToolInput } from '../../../src/shared/bot-tools'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

function resolveHeaderValue(server: PhoneMcpServer, rawKey: string, value: string): string {
  const trimmedKey = rawKey.trim()
  const trimmedValue = value.trim()
  const prefix = mcpCatalogEntryOf(server)?.headers?.find(
    (header) => header.key.toLowerCase() === trimmedKey.toLowerCase()
  )?.value
  return prefix && trimmedValue !== '' && !/\s/.test(trimmedValue)
    ? `${prefix}${trimmedValue}`
    : value
}

export function buildRecoveredSecretConfig(
  server: PhoneMcpServer,
  details: BotToolDetails,
  entries: readonly (readonly [string, string])[]
): BotToolInput {
  const detailsServer = details.server
  if ('url' in detailsServer) {
    // All HTTP headers live in one sealed credential envelope; when unreadable, every header must be replaced.
    return {
      name: detailsServer.name,
      url: detailsServer.url,
      transport: 'http',
      headers: entries.map(([rawKey, value]) => ({
        key: rawKey.trim(),
        value: resolveHeaderValue(server, rawKey, value)
      }))
    }
  }
  const replaced = new Map(entries.map(([rawKey, value]) => [rawKey.trim(), value]))
  const kept = detailsServer.env
    .filter((entry) => !replaced.has(entry.key))
    .map((entry) => ({ key: entry.key, keep: true as const }))
  return {
    name: detailsServer.name,
    command: detailsServer.command,
    args: detailsServer.args,
    env: [...kept, ...[...replaced].map(([key, value]) => ({ key, value }))]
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
  const detailsServer = props.details?.server
  const isHttp = detailsServer !== undefined && 'url' in detailsServer
  const multiHttpHeaders =
    detailsServer !== undefined && 'url' in detailsServer && detailsServer.headers.length > 1
      ? detailsServer.headers
      : null
  const headerPlaceholder = (key: string): string | undefined => {
    const matchedPrefix = mcpCatalogEntryOf(props.server)?.headers?.find(
      (header) => header.key.toLowerCase() === key.trim().toLowerCase()
    )?.value
    return matchedPrefix
      ? t('mcpServers.headerTokenPlaceholder', 'Paste token ({{prefix}} added)', {
          prefix: matchedPrefix.trim()
        })
      : undefined
  }
  return (
    <BottomDrawer visible={props.initialKey !== null} onClose={props.onClose}>
      {props.initialKey !== null && props.details ? (
        multiHttpHeaders ? (
          <MobileBotToolValuePage
            title={t('mcpServers.header', 'Header')}
            initial={multiHttpHeaders.map(() => '')}
            fields={() =>
              multiHttpHeaders.map((header) => ({
                label: header.key,
                placeholder: headerPlaceholder(header.key),
                secret: true,
                required: true,
                maxLength: 4096
              }))
            }
            onCancel={props.onClose}
            onDone={(values) => {
              if (!props.details) {
                return
              }
              props.onSave(
                buildRecoveredSecretConfig(
                  props.server,
                  props.details,
                  multiHttpHeaders.map(
                    (header, index) => [header.key, values[index] ?? ''] as const
                  )
                )
              )
            }}
          />
        ) : (
          <MobileBotToolValuePage
            title={
              isHttp
                ? t('mcpServers.header', 'Header')
                : t('mcpServers.envVar', 'Environment variable')
            }
            initial={[props.initialKey, '']}
            fields={([currentKey]) => [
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
                placeholder: isHttp ? headerPlaceholder(currentKey) : undefined,
                secret: true,
                required: true,
                maxLength: 4096
              }
            ]}
            onCancel={props.onClose}
            onDone={([key, value]) => {
              if (!props.details) {
                return
              }
              props.onSave(buildRecoveredSecretConfig(props.server, props.details, [[key, value]]))
            }}
          />
        )
      ) : null}
    </BottomDrawer>
  )
}
