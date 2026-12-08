// Re-enter headers or an environment value for an unreadable server, saving via mcpServers.update.
import { useState } from 'react'
import { Plus } from 'lucide-react-native'
import type { BotToolDetails, BotToolInput } from '../../../src/shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '../../../src/shared/identifiers/non-secure-context-uuid'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Sheet } from '../ui/components/Sheet'
import { SheetHeader } from '../ui/components/sheet-header'
import type { PhoneMcpServer } from './mcp-server-operations'
import { McpNote } from './mcp-server-row-parts'
import {
  buildRecoveredSecretConfig,
  canSaveRecoveryHeaders,
  headerPrefixFor,
  initialRecoveryHeaders,
  MAX_RECOVERY_HEADER_VALUE_LENGTH,
  MAX_RECOVERY_HEADERS,
  recoveryHeaderError,
  type RecoveryHeader
} from './mcp-secret-recovery'

export { buildRecoveredSecretConfig }

function HttpRecoveryHeadersEditor(props: {
  server: PhoneMcpServer
  details: BotToolDetails
  saving?: boolean
  onClose: () => void
  onSave: (config: BotToolInput) => void
}) {
  const t = useMobileTranslation()
  const [headers, setHeaders] = useState<RecoveryHeader[]>(() =>
    initialRecoveryHeaders(props.server, props.details)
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
    const matchedPrefix = headerPrefixFor(props.server, key)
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
          {
            label: t('mcpServers.headerName', 'Name'),
            required: true,
            maxLength: 256
          },
          {
            label: t('mcpServers.headerValue', 'Value'),
            placeholder: headerPlaceholder(currentKey),
            secret: true,
            required: true,
            maxLength: MAX_RECOVERY_HEADER_VALUE_LENGTH
          }
        ]}
        problem={([currentKey, currentValue]) => {
          const error = recoveryHeaderError(
            headers,
            index,
            currentKey,
            currentValue,
            headerPrefixFor(props.server, currentKey)
          )
          if (error === 'duplicate') {
            return {
              text: t(
                'bots.tools.input.namesRepeat',
                'Each header or environment name must be unique.'
              )
            }
          }
          if (error !== null) {
            return {
              text: t(
                'bots.tools.input.rowInvalid',
                'Enter a valid name and value for every row, or remove the row.'
              )
            }
          }
          return null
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
        onDone={([rawKey, value]) => {
          const trimmedKey = rawKey.trim()
          const prefix = headerPrefixFor(props.server, trimmedKey)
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

  const canSave = canSaveRecoveryHeaders(headers) && !props.saving
  const save = () => {
    if (!canSave) {
      return
    }
    props.onSave(
      buildRecoveredSecretConfig(
        props.server,
        props.details,
        headers.map((header) => [header.key, header.value] as const)
      )
    )
  }

  return (
    <>
      <SheetHeader
        kind="form"
        title={t('mcpServers.headers', 'Headers')}
        cancel={{
          label: t('common.cancel', 'Cancel'),
          onPress: props.onClose,
          disabled: props.saving
        }}
        confirm={{
          label: t('common.save', 'Save'),
          onPress: save,
          disabled: !canSave || props.saving
        }}
      />
      <McpNote className="pt-2">
        {t(
          'mcpServers.reenterHeadersNote',
          'Saving replaces all saved headers for this server. Enter every header it requires before saving.'
        )}
      </McpNote>
      <ListSection first>
        {headers.map((header, index) => (
          <ListRow
            key={header.id}
            title={header.key}
            subtitle={
              header.prefix && header.value.trim() === ''
                ? t(
                    'mcpServers.headerPrefixHint',
                    'Paste your token ({{prefix}} is added automatically)',
                    { prefix: header.prefix.trim() }
                  )
                : undefined
            }
            value={header.value ? '••••••' : t('mcpServers.headerEmpty', 'Empty')}
            navigates
            disabled={props.saving}
            onPress={() => setEditing({ index })}
          />
        ))}
        {headers.length < MAX_RECOVERY_HEADERS ? (
          <ListRow
            key="add"
            title={t('mcpServers.addHeader', 'Add header')}
            tone="action"
            leading={{ kind: 'icon', icon: Plus }}
            disabled={props.saving}
            onPress={() => setEditing({ index: null })}
          />
        ) : null}
      </ListSection>
    </>
  )
}

export function MobileMcpSecretSheet(props: {
  server: PhoneMcpServer
  details: BotToolDetails | null
  initialKey: string | null
  saving?: boolean
  onClose: () => void
  onSave: (config: BotToolInput) => void
}) {
  const t = useMobileTranslation()
  const detailsServer = props.details?.server
  const isHttp = detailsServer !== undefined && 'url' in detailsServer
  const handleClose = () => {
    if (!props.saving) {
      props.onClose()
    }
  }
  return (
    <Sheet
      visible={props.initialKey !== null}
      dismissible={!props.saving}
      onClose={handleClose}
      detent="large"
    >
      {props.initialKey !== null && props.details ? (
        isHttp ? (
          <HttpRecoveryHeadersEditor
            server={props.server}
            details={props.details}
            saving={props.saving}
            onClose={handleClose}
            onSave={props.onSave}
          />
        ) : (
          <MobileBotToolValuePage
            title={t('mcpServers.envVar', 'Environment variable')}
            initial={[props.initialKey, '']}
            busy={props.saving}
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
                maxLength: MAX_RECOVERY_HEADER_VALUE_LENGTH
              }
            ]}
            onCancel={handleClose}
            onDone={([key, value]) => {
              if (!props.details) {
                return
              }
              props.onSave(buildRecoveredSecretConfig(props.server, props.details, [[key, value]]))
            }}
          />
        )
      ) : null}
    </Sheet>
  )
}
