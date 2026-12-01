// Re-enter headers or an environment value for an unreadable server, saving via mcpServers.update.
import { useState } from 'react'
import { Plus } from 'lucide-react-native'
import {
  BOT_TOOL_HEADER_NAME_PATTERN,
  type BotToolDetails,
  type BotToolInput
} from '../../../src/shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '../../../src/shared/identifiers/non-secure-context-uuid'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { SettingsSection } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

export type RecoveryHeader = { id: string; key: string; value: string; prefix?: string }

function presetHeaderPrefix(server: PhoneMcpServer, rawKey: string): string | undefined {
  const trimmedKey = rawKey.trim()
  return mcpCatalogEntryOf(server)?.headers?.find(
    (header) => header.key.toLowerCase() === trimmedKey.toLowerCase()
  )?.value
}

function resolveHeaderValue(server: PhoneMcpServer, rawKey: string, value: string): string {
  const trimmedValue = value.trim()
  const prefix = presetHeaderPrefix(server, rawKey)
  return prefix && trimmedValue !== '' && !/\s/.test(trimmedValue)
    ? `${prefix}${trimmedValue}`
    : value
}

/** Seed HTTP recovery rows from known details headers, catalog preset headers, or an initial key. */
export function initialHttpRecoveryHeaders(
  server: PhoneMcpServer,
  details: BotToolDetails,
  initialKey: string
): RecoveryHeader[] {
  if (!('url' in details.server)) {
    return []
  }
  if (details.server.headers.length > 0) {
    return details.server.headers.map((header) => {
      const prefix = presetHeaderPrefix(server, header.key)
      return {
        id: createUuid(),
        key: header.key,
        value: '',
        ...(prefix ? { prefix } : {})
      }
    })
  }
  const presetHeaders = mcpCatalogEntryOf(server)?.headers ?? []
  if (presetHeaders.length > 0) {
    return presetHeaders.map((header) => ({
      id: createUuid(),
      key: header.key,
      value: '',
      ...(header.value ? { prefix: header.value } : {})
    }))
  }
  const trimmed = initialKey.trim()
  return trimmed ? [{ id: createUuid(), key: trimmed, value: '' }] : []
}

/** Validates one HTTP recovery header against HTTP header syntax and sibling rows. */
export function httpRecoveryHeaderProblem(
  headers: readonly RecoveryHeader[],
  editingIndex: number | null,
  rawKey: string,
  value: string,
  t: Translate
): string | null {
  const trimmedKey = rawKey.trim()
  if (trimmedKey && !BOT_TOOL_HEADER_NAME_PATTERN.test(trimmedKey)) {
    return t(
      'bots.tools.input.rowInvalid',
      'Enter a valid name and value for every row, or remove the row.'
    )
  }
  if (
    trimmedKey &&
    headers.some(
      (header, index) =>
        index !== editingIndex && header.key.trim().toLowerCase() === trimmedKey.toLowerCase()
    )
  ) {
    return t('bots.tools.input.namesRepeat', 'Each header or environment name must be unique.')
  }
  if (/[\r\n]/.test(value)) {
    return t(
      'bots.tools.input.rowInvalid',
      'Enter a valid name and value for every row, or remove the row.'
    )
  }
  return null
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

function HttpRecoveryHeadersSheet(props: {
  server: PhoneMcpServer
  details: BotToolDetails
  initialKey: string
  onClose: () => void
  onSave: (config: BotToolInput) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [headers, setHeaders] = useState<RecoveryHeader[]>(() =>
    initialHttpRecoveryHeaders(props.server, props.details, props.initialKey)
  )
  const [editing, setEditing] = useState<{ index: number | null } | null>(null)
  useBackClaim(() => {
    if (editing !== null) {
      setEditing(null)
      return true
    }
    return false
  })
  const headerPlaceholder = (key: string): string | undefined => {
    const matchedPrefix = presetHeaderPrefix(props.server, key)
    return matchedPrefix
      ? t('mcpServers.headerTokenPlaceholder', 'Paste token ({{prefix}} added)', {
          prefix: matchedPrefix.trim()
        })
      : undefined
  }
  if (editing !== null) {
    const index = editing.index
    const row = index === null ? null : headers[index]
    return (
      <MobileBotToolValuePage
        title={t('mcpServers.header', 'Header')}
        initial={[row?.key ?? '', row?.value ?? '']}
        fields={([currentKey]) => [
          { label: t('mcpServers.headerName', 'Name'), required: true, maxLength: 256 },
          {
            label: t('mcpServers.headerValue', 'Value'),
            placeholder: headerPlaceholder(currentKey),
            secret: true,
            required: true,
            maxLength: 4096
          }
        ]}
        problem={([key, value]) => {
          const text = httpRecoveryHeaderProblem(headers, index, key, value, t)
          return text ? { text } : null
        }}
        remove={
          index === null
            ? undefined
            : {
                label: t('mcpServers.removeHeader', 'Remove header'),
                onPress: () => {
                  setHeaders(headers.filter((_, at) => at !== index))
                  setEditing(null)
                }
              }
        }
        onCancel={() => setEditing(null)}
        onDone={([key, value]) => {
          const trimmedKey = key.trim()
          const prefix = presetHeaderPrefix(props.server, trimmedKey)
          const next: RecoveryHeader = {
            id: row?.id ?? createUuid(),
            key: trimmedKey,
            value,
            ...(prefix ? { prefix } : {})
          }
          setHeaders(
            index === null ? [...headers, next] : headers.map((h, at) => (at === index ? next : h))
          )
          setEditing(null)
        }}
      />
    )
  }
  const unfilled = (header: RecoveryHeader) => header.value === ''
  const ready =
    headers.length > 0 &&
    headers.every((header, index) => {
      const trimmedKey = header.key.trim()
      return (
        trimmedKey !== '' &&
        !unfilled(header) &&
        httpRecoveryHeaderProblem(headers, index, trimmedKey, header.value, t) === null
      )
    })
  return (
    <>
      <SheetHeader
        title={t('mcpServers.headers', 'Headers')}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onClose }}
        trailing={{
          label: t('common.save', 'Save'),
          disabled: !ready,
          onPress: () =>
            props.onSave(
              buildRecoveredSecretConfig(
                props.server,
                props.details,
                headers.map((header) => [header.key, header.value] as const)
              )
            )
        }}
      />
      <SettingsSection first>
        {headers.map((header, index) => (
          <ListRow
            key={header.id}
            title={header.key}
            subtitle={
              header.prefix && unfilled(header)
                ? t(
                    'mcpServers.headerPrefixHint',
                    'Paste your token ({{prefix}} is added automatically)',
                    { prefix: header.prefix.trim() }
                  )
                : undefined
            }
            value={unfilled(header) ? t('mcpServers.headerEmpty', 'Empty') : '••••••'}
            navigates
            onPress={() => setEditing({ index })}
          />
        ))}
        <ListRow
          key="add"
          title={t('mcpServers.addHeader', 'Add header')}
          leading={<Plus size={18} color={colors.textMuted} />}
          onPress={() => setEditing({ index: null })}
        />
      </SettingsSection>
    </>
  )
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
  return (
    <BottomDrawer visible={props.initialKey !== null} onClose={props.onClose}>
      {props.initialKey !== null && props.details ? (
        isHttp ? (
          <HttpRecoveryHeadersSheet
            server={props.server}
            details={props.details}
            initialKey={props.initialKey}
            onClose={props.onClose}
            onSave={props.onSave}
          />
        ) : (
          <MobileBotToolValuePage
            title={t('mcpServers.envVar', 'Environment variable')}
            initial={[props.initialKey, '']}
            fields={() => [
              {
                label: t('mcpServers.envName', 'Name'),
                required: true,
                maxLength: 256
              },
              {
                label: t('mcpServers.envValue', 'Value'),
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
