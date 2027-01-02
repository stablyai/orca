// Re-enter headers or an environment value for an unreadable server, saving via mcpServers.update.
import { useLayoutEffect, useState } from 'react'
import { Plus } from 'lucide-react-native'
import type { BotToolDetails, BotToolInput } from '#shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '#shared/identifiers/non-secure-context-uuid'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { PhoneMcpServer } from './mcp-server-operations'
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

function HttpRecoveryHeadersEditor(props: {
  server: PhoneMcpServer
  details: BotToolDetails
  saving?: boolean
  onClose: () => void
  onSave: (config: BotToolInput) => void
  onUnsavedChange: (unsaved: boolean) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [headers, setHeaders] = useState<RecoveryHeader[]>(() =>
    initialRecoveryHeaders(props.server, props.details)
  )
  const [startKeys] = useState(() => headers.map((header) => header.key))
  const [editing, setEditing] = useState<{ index: number | null } | null>(null)
  const [editingUnsaved, setEditingUnsaved] = useState(false)
  const { onUnsavedChange } = props
  const unsaved =
    editingUnsaved ||
    headers.length !== startKeys.length ||
    headers.some((header, index) => header.key !== startKeys[index] || header.value !== '')
  useLayoutEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [onUnsavedChange, unsaved])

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
        onUnsavedChange={setEditingUnsaved}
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
        title={t('mcpServers.headers', 'Headers')}
        leading={{
          label: t('common.cancel', 'Cancel'),
          symbol: 'close',
          onPress: props.onClose,
          disabled: props.saving
        }}
        trailing={{
          label: t('common.save', 'Save'),
          symbol: 'check',
          onPress: save,
          disabled: !canSave,
          busy: props.saving
        }}
      />
      <SettingsNote>
        {t(
          'mcpServers.reenterHeadersNote',
          'Saving replaces all saved headers for this server. Enter every header it requires before saving.'
        )}
      </SettingsNote>
      <SettingsSection first>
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
            leading={<Plus size={18} color={colors.textMuted} />}
            disabled={props.saving}
            onPress={() => setEditing({ index: null })}
          />
        ) : null}
      </SettingsSection>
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
  const [unsaved, setUnsaved] = useState(false)
  const handleClose = () => {
    if (!props.saving) {
      props.onClose()
    }
  }
  return (
    <BottomDrawer
      visible={props.initialKey !== null}
      dismissible={!props.saving && !unsaved}
      onClose={handleClose}
    >
      {props.initialKey !== null && props.details ? (
        isHttp ? (
          <HttpRecoveryHeadersEditor
            server={props.server}
            details={props.details}
            saving={props.saving}
            onClose={handleClose}
            onSave={props.onSave}
            onUnsavedChange={setUnsaved}
          />
        ) : (
          <MobileBotToolValuePage
            title={t('mcpServers.envVar', 'Environment variable')}
            initial={[props.initialKey, '']}
            busy={props.saving}
            onUnsavedChange={setUnsaved}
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
    </BottomDrawer>
  )
}
