// Custom server: one field takes a URL, a start command, an mcpServers block or `mcp add` lines. The
// host reads it (the phone ships no parser): a preview names what it found, and Add sends the text.
// A plain URL can carry headers, kept as names once saved.
import { useEffect, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react-native'
import { botToolNameFrom, freeBotToolName } from '../../../src/shared/bot-tools'
import { createNonSecureContextUuid as createUuid } from '../../../src/shared/identifiers/non-secure-context-uuid'
import { SheetHeader as OldSheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { SheetForm } from '../ui/components/sheet-form'
import { SheetHeader } from '../ui/components/sheet-header'
import { Spinner } from '../ui/components/Progress'
import { View } from '../ui/primitives'
import { MonoTextField } from '../project-admission/mono-text-field'
import { MobileBotToolValuePage } from '../bots/tools/MobileBotToolValuePage'
import { McpListRow } from './mcp-list-row'
import { mcpServerAdd, mcpServerPreviewPaste, type PhoneMcpServer } from './mcp-server-operations'

/** A catalog app's address, its name, and headers it needs filled in (GitHub's token). */
export type McpCustomPreset = {
  source: string
  name: string
  headers: readonly { key: string; value: string }[]
}

type Header = { id: string; key: string; value: string; prefix?: string }
type Preview = { name: string; transport: 'http' | 'command'; detail: string }

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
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
  onAdded: (servers: PhoneMcpServer[]) => void
}) {
  const t = useMobileTranslation()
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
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
  const typed = source.trim()
  const { preset, taken } = props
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
    void mcpServerAdd
      .request(props.client, params, { failWhenDisconnected: true })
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
        setError(messageOf(caught))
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
        {/* Kept: ui SheetHeader has no back chevron for a page pushed inside the sheet. */}
        <OldSheetHeader title={t('mcpServers.headers', 'Headers')} onBack={back} />
        {props.banner}
        <ListSection first>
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
            tone="action"
            leading={{ kind: 'icon', icon: Plus }}
            onPress={() => setEditing({ index: null })}
          />
        </ListSection>
      </>
    )
  }
  return (
    <>
      <View>
        <SheetHeader
          kind="form"
          title={t('mcpServers.customServer', 'Custom server')}
          cancel={{
            label: t('common.cancel', 'Cancel'),
            onPress: props.onCancel,
            disabled: saving
          }}
          confirm={
            saving
              ? undefined
              : {
                  label: t('mcpServers.addButton', 'Add'),
                  onPress: add,
                  disabled: !typed || !props.online || missing !== undefined
                }
          }
        />
        {/* The spinner stands in for Add in its own slot while the server is added. */}
        {saving ? (
          <View className="absolute top-0 right-4 h-11 w-18 items-end justify-center">
            <Spinner />
          </View>
        ) : null}
      </View>
      {props.banner}
      <SheetForm>
        <MonoTextField
          multiline
          label={t('mcpServers.sourceLabel', 'Server URL or start command')}
          value={source}
          onChangeText={(next) => {
            setSource(next)
            setError(null)
          }}
          placeholder={t('mcpServers.sourcePlaceholder', 'https://… or npx …')}
          helper={t(
            'mcpServers.sourceNote',
            'Paste a server URL, a start command or an mcpServers config.'
          )}
          error={error ?? undefined}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus={!props.preset}
          disabled={saving}
        />
      </SheetForm>
      {servers.length > 0 || url ? (
        <ListSection
          header={t('mcpServers.details', 'Details')}
          footer={
            missing
              ? t('mcpServers.headerMissing', 'Fill in {{header}} to add this server.', {
                  header: missing.key
                })
              : t('mcpServers.trust', 'Only add software you trust.')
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
            <McpListRow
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
        </ListSection>
      ) : null}
    </>
  )
}
