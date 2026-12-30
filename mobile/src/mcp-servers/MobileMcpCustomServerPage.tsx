// Custom server: one field takes a URL, a start command, an mcpServers block or `mcp add` lines. The
// host reads it (the phone ships no parser): a preview names what it found, and Add sends the text.
// A plain URL can carry headers, kept as names once saved.
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react-native'
import { botToolNameFrom, freeBotToolName } from '../../../src/shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '../../../src/shared/identifiers/non-secure-context-uuid'
import { ListRow, SectionHeader } from '../components/list/ListGroup'
import { TextField } from '../components/composer-input/TextField'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { toolChangeErrorText } from '../bots/core/bot-failure-message'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { useToolAddSend } from '../bots/tools/use-tool-add-send'
import { mcpServerAdd, mcpServerPreviewPaste, type PhoneMcpServer } from './mcp-server-operations'

/** A catalog app's address, its name, and headers it needs filled in (GitHub's token). */
export type McpCustomPreset = {
  source: string
  name: string
  headers: readonly { key: string; value: string }[]
}

type Header = { id: string; key: string; value: string; prefix?: string }
type Preview = { name: string; transport: 'http' | 'command'; detail: string }

const PREVIEW_DELAY_MS = 250

/** What the host reads in the paste, once typing pauses; null until it answers for this text. */
function usePastePreview(client: RpcClient | null, typed: string): Preview[] | null {
  const [preview, setPreview] = useState<{ source: string; servers: Preview[] } | null>(null)
  useEffect(() => {
    if (!client || !typed) {
      return undefined
    }
    let live = true
    const timer = setTimeout(() => {
      void mcpServerPreviewPaste
        .request(client, { source: typed })
        .then((reply) => mcpServerPreviewPaste.interpret(reply).servers)
        // A paste it can't read previews as nothing; Add then says why.
        .catch(() => [])
        .then((servers) => live && setPreview({ source: typed, servers }))
    }, PREVIEW_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, typed])
  return preview?.source === typed ? preview.servers : null
}

export function MobileMcpCustomServerPage(props: {
  client: RpcClient | null
  hostName: string
  /** The host's server names, for the name a preset or a headed URL is saved under. */
  taken: ReadonlySet<string>
  preset?: McpCustomPreset
  online: boolean
  banner?: ReactNode
  onCancel: () => void
  onUnsavedChange: (unsaved: boolean) => void
  onAdded: (servers: PhoneMcpServer[]) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [source, setSource] = useState(props.preset?.source ?? '')
  // Start preset token headers empty; the scheme prefix ("Bearer ") is added on save for bare tokens.
  const [headers, setHeaders] = useState<Header[]>(() =>
    (props.preset?.headers ?? []).map((header) => ({
      id: createUuid(),
      key: header.key,
      value: '',
      ...(header.value ? { prefix: header.value } : {})
    }))
  )
  // The headers page, then one header on it (null index: a new one).
  const [editing, setEditing] = useState<{ index: number | null } | 'list' | null>(null)
  const [headerEdited, setHeaderEdited] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sendAdd = useToolAddSend()
  useBackClaim(() => {
    if (editing !== null && editing !== 'list') {
      setEditing('list')
    } else if (editing === 'list') {
      setEditing(null)
    } else if (!saving) {
      props.onCancel()
    }
    return true
  })
  const { onUnsavedChange, preset, taken } = props
  const presetKeys = (preset?.headers ?? []).map((header) => header.key)
  const unsaved =
    headerEdited ||
    (source !== '' && source !== (preset?.source ?? '')) ||
    headers.some(({ key, value }) => value !== '' || !presetKeys.includes(key))
  useLayoutEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [onUnsavedChange, unsaved])
  const typed = source.trim()
  const servers = usePastePreview(props.client, typed) ?? []
  const one = servers.length === 1 ? servers[0] : null
  // Headers go with a plain URL; a pasted block carries its own.
  const url = /^https?:\/\/\S+$/i.test(typed)
  const name = preset
    ? freeBotToolName(preset.name, taken)
    : (one?.name ?? (url ? freeBotToolName(botToolNameFrom(typed), taken) : ''))
  const sent = url ? headers.filter((header) => header.key.trim()) : []
  const unfilled = (header: Header) => header.value.trim() === ''
  const missing = sent.find(unfilled)
  const add = () => {
    if (!props.client || !typed || saving || !props.online || missing) {
      return
    }
    setSaving(true)
    setError(null)
    const params =
      sent.length > 0
        ? {
            config: {
              name,
              url: typed,
              transport: 'http' as const,
              headers: sent.map(({ key, value, prefix }) => {
                const trimmed = value.trim()
                // Only the catalog app's own URL and a bare token; an explicit scheme stays as typed.
                const resolved =
                  prefix && preset && typed === preset.source.trim() && !/\s/.test(trimmed)
                    ? `${prefix}${trimmed}`
                    : value
                return { key: key.trim(), value: resolved }
              })
            }
          }
        : preset
          ? { source: typed, name }
          : { source: typed }
    const entered = JSON.stringify([typed, sent])
    void sendAdd(props.client, mcpServerAdd.operation.method, entered, (host, writeId) =>
      mcpServerAdd.request(host, { ...params, ...writeId }, { failWhenDisconnected: true })
    )
      .then((reply) => {
        const interpreted = mcpServerAdd.interpret(reply)
        const added =
          interpreted.servers && interpreted.servers.length > 0
            ? interpreted.servers
            : [interpreted.server]
        props.onAdded(added)
      })
      .catch((caught: unknown) => {
        setSaving(false)
        setError(toolChangeErrorText(caught))
      })
  }
  const back = {
    label: t('mcpServers.customServer', 'Custom server'),
    onPress: () => setEditing(null)
  }
  if (editing !== null && editing !== 'list') {
    const index = editing.index
    const row = index === null ? null : headers[index]
    const prefixLabel = row?.prefix?.trim()
    return (
      <MobileBotToolValuePage
        onUnsavedChange={setHeaderEdited}
        title={t('mcpServers.header', 'Header')}
        initial={[row?.key ?? '', row?.value ?? '']}
        fields={() => [
          { label: t('mcpServers.headerName', 'Name'), required: true, maxLength: 256 },
          {
            label: t('mcpServers.headerValue', 'Value'),
            placeholder: prefixLabel
              ? t('mcpServers.headerTokenPlaceholder', 'Paste token ({{prefix}} added)', {
                  prefix: prefixLabel
                })
              : undefined,
            secret: true,
            required: true,
            maxLength: 4096
          }
        ]}
        remove={
          index === null
            ? undefined
            : {
                label: t('mcpServers.removeHeader', 'Remove header'),
                onPress: () => {
                  setHeaders(headers.filter((_, at) => at !== index))
                  setEditing('list')
                }
              }
        }
        onCancel={() => setEditing('list')}
        onDone={([key, value]) => {
          const trimmedKey = key.trim()
          const next: Header = {
            id: row?.id ?? createUuid(),
            key: trimmedKey,
            value,
            ...(row?.prefix && trimmedKey === row.key ? { prefix: row.prefix } : {})
          }
          setHeaders(
            index === null ? [...headers, next] : headers.map((h, at) => (at === index ? next : h))
          )
          setEditing('list')
        }}
      />
    )
  }
  if (editing === 'list') {
    return (
      <>
        <SheetHeader title={t('mcpServers.headers', 'Headers')} onBack={back} />
        {props.banner}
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
  return (
    <>
      <SheetHeader
        title={t('mcpServers.customServer', 'Custom server')}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onCancel, disabled: saving }}
        trailing={{
          label: t('mcpServers.addButton', 'Add'),
          onPress: add,
          disabled: !typed || !props.online || missing !== undefined,
          busy: saving
        }}
      />
      {props.banner}
      <SectionHeader title={t('mcpServers.sourceLabel', 'Server URL or start command')} first />
      <TextField
        monospace
        style={{ paddingVertical: spacing.sm }}
        value={source}
        onChangeText={(next) => {
          setSource(next)
          setError(null)
        }}
        placeholder={t('mcpServers.sourcePlaceholder', 'https://… or npx …')}
        accessibilityLabel={t('mcpServers.sourceLabel', 'Server URL or start command')}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={!props.preset}
        multiline
        editable={!saving}
      />
      <SettingsNote error={error !== null}>
        {error ??
          t(
            'mcpServers.sourceNote',
            'Paste a server URL, a start command or an mcpServers config.'
          )}
      </SettingsNote>
      {servers.length > 0 || url ? (
        <SettingsSection
          title={t('mcpServers.details', 'Details')}
          footer={
            missing ? (
              <SettingsNote>
                {t('mcpServers.headerMissing', 'Fill in {{header}} to add this server.', {
                  header: missing.key
                })}
              </SettingsNote>
            ) : (
              t('mcpServers.trust', 'Only add software you trust.')
            )
          }
        >
          {servers.length <= 1 ? (
            <ListRow
              key="type"
              title={t('mcpServers.serverType', 'Server type')}
              value={
                one?.transport === 'command'
                  ? t('mcpServers.commandMode', 'Run a command')
                  : t('mcpServers.urlMode', 'Connect to a URL')
              }
            />
          ) : null}
          {servers.length <= 1 ? (
            <ListRow key="name" title={t('mcpServers.serverName', 'Server name')} value={name} />
          ) : (
            <ListRow
              key="servers"
              title={t('mcpServers.servers', 'Servers')}
              subtitle={servers.map((server) => server.name).join(', ')}
              subtitleLines={3}
            />
          )}
          {url ? (
            <ListRow
              key="headers"
              title={t('mcpServers.headers', 'Headers')}
              value={
                sent.length === 0
                  ? t('mcpServers.headersNone', 'None')
                  : sent.map((header) => header.key).join(', ')
              }
              navigates
              disabled={saving}
              onPress={() => setEditing('list')}
            />
          ) : null}
        </SettingsSection>
      ) : null}
    </>
  )
}
