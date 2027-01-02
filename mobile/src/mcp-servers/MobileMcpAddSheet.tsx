// Add an MCP server: Custom server on top, then the apps the desktop's Add dialog lists, with search
// and the category filter in the bar under the thumb, as Add a connector has them. An app already on
// the host says Added and opens its page; one that takes a token opens Custom server filled in.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Plus, ListFilter, X } from 'lucide-react-native'
import { botMcpAppLine } from '../../../src/shared/bots/connectors/bot-app-lines'
import { botMcpAppUrl, botMcpAppUrlPlace } from '../../../src/shared/bots/connectors/bot-mcp-apps'
import { foldSearchText } from '../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import {
  MCP_SERVER_CATALOG,
  catalogInstallName,
  serverMatchesEndpoint,
  MCP_SERVER_CATALOG_CATEGORIES,
  type McpServerCatalogCategory,
  type McpServerCatalogEntry
} from '../../../src/shared/mcp-servers/mcp-server-catalog'
import { toolChangeErrorText } from '../bots/core/bot-failure-message'
import { useToolAddSend } from '../bots/tools/use-tool-add-send'
import { PushLevels } from '../components/bottom-drawer/BottomDrawer'
import { AppLogo } from '../components/icons/AppLogo'
import { useBottomDrawerModalHostBackClaim } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { MobileNoMatchState } from '../components/feedback/MobileStateView'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { BottomSearchBar } from '../components/nav-bar/BottomSearchBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SheetPageSearchScroll, useSheetPageFooter } from '../components/nav-bar/sheet-page-scroll'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { triggerError } from '../platform/haptics/haptics'
import { SettingsSection } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { isWriteUnconfirmed } from '../transport/rpc/remembered-write'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileMcpCustomServerPage, type McpCustomPreset } from './MobileMcpCustomServerPage'
import { mcpServerAdd, type PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

type Page = { kind: 'catalog' } | { kind: 'filter' } | { kind: 'custom'; preset?: McpCustomPreset }

export function MobileMcpAddSheet(props: {
  client: RpcClient | null
  hostName: string
  servers: readonly PhoneMcpServer[]
  online: boolean
  banner?: ReactNode
  onClose: () => void
  onUnsavedChange: (unsaved: boolean) => void
  /** Asks before dropping what was typed for a server; `discard` runs only on a yes. */
  onAskDiscard: (discard: () => void) => void
  /** A server on the host now, added here or already there: its page opens. */
  onOpen: (server: PhoneMcpServer) => void
  /** Multiple servers added at once from a pasted config: return to the list with all of them. */
  onAddedMany: (servers: PhoneMcpServer[]) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [page, setPage] = useState<Page>({ kind: 'catalog' })
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<McpServerCatalogCategory | null>(null)
  const [barHeight, setBarHeight] = useState(0)
  const [adding, setAdding] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ id: string; text: string; lost: boolean } | null>(null)
  const sendAdd = useToolAddSend()
  const open = useRef(true)
  useEffect(
    () => () => {
      open.current = false
    },
    []
  )
  const taken = useMemo(() => new Set(props.servers.map((server) => server.name)), [props.servers])
  const showCatalog = () => setPage({ kind: 'catalog' })
  // Custom server claims its own Back, and the sheet closes on the catalog's.
  const filterBack = page.kind === 'filter' ? showCatalog : null
  useBottomDrawerModalHostBackClaim(filterBack)
  useBackClaim(
    filterBack
      ? () => {
          filterBack()
          return true
        }
      : null
  )
  const categoryLabel: Record<McpServerCatalogCategory, string> = {
    coding: t('mcpServers.category.coding', 'Coding'),
    chat: t('mcpServers.category.chat', 'Chat'),
    monitoring: t('mcpServers.category.monitoring', 'Monitoring'),
    docs: t('mcpServers.category.docs', 'Docs and projects'),
    more: t('mcpServers.category.more', 'More')
  }
  const onHost = (entry: McpServerCatalogEntry) =>
    entry.matchByEndpoint
      ? props.servers.find((server) => serverMatchesEndpoint(entry, server))
      : (props.servers.find((server) => mcpCatalogEntryOf(server)?.id === entry.id) ??
        props.servers.find(
          (server) =>
            server.transport === 'http' && botMcpAppUrlPlace(entry, server.detail) !== null
        ))
  const words = toSearchWords(query)
  const shown = MCP_SERVER_CATALOG_CATEGORIES.flatMap((category) =>
    MCP_SERVER_CATALOG.filter((entry) => entry.category === category)
  ).filter(
    (entry) =>
      (filter === null || entry.category === filter) &&
      words.every((word) =>
        includesComposedSearchText(foldSearchText(`${entry.name} ${botMcpAppLine(entry, t)}`), word)
      )
  )

  useSheetPageFooter(
    page.kind === 'catalog' ? (
      <BottomSearchBar
        value={query}
        onChangeText={setQuery}
        placeholder={t('mcpServers.searchApps', 'Search apps')}
        bottomInset={0}
        inSheet
        onCoveredHeightChange={setBarHeight}
        leading={{
          icon: ListFilter,
          accessibilityLabel: filter
            ? t('mcpServers.filterActive', 'Filter, {{filter}}', { filter: categoryLabel[filter] })
            : t('mcpServers.filter', 'Filter'),
          onPress: () => setPage({ kind: 'filter' }),
          badge: filter === null ? 0 : 1
        }}
      />
    ) : null
  )

  const pick = (entry: McpServerCatalogEntry) => {
    // One add at a time: its answer opens its page, which would close a form opened meanwhile.
    if (adding !== null) {
      return
    }
    setFailed(null)
    const added = onHost(entry)
    if (added) {
      props.onOpen(added)
      return
    }
    const source = botMcpAppUrl(entry)
    // A token to paste, or a site to pick: Custom server shows them before Add.
    if (entry.headers || entry.variable) {
      setPage({ kind: 'custom', preset: { source, name: entry.id, headers: entry.headers ?? [] } })
      return
    }
    if (!props.client) {
      return
    }
    setAdding(entry.id)
    void sendAdd(props.client, mcpServerAdd.operation.method, entry.id, (host, writeId) =>
      mcpServerAdd.request(
        host,
        { source, name: catalogInstallName(entry, props.servers), ...writeId },
        { failWhenDisconnected: true }
      )
    )
      .then((reply) => {
        const server = mcpServerAdd.interpret(reply).server
        // Closed meanwhile: the server is on the list, but nothing opens over where the user went.
        if (open.current) {
          props.onOpen(server)
        }
      })
      .catch((caught: unknown) => {
        if (open.current) {
          triggerError()
          setFailed({
            id: entry.id,
            text: toolChangeErrorText(caught),
            lost: isWriteUnconfirmed(caught)
          })
        }
      })
      .finally(() => open.current && setAdding(null))
  }

  return (
    <PushLevels
      // A new filter is a new list, which starts at its top.
      level={page.kind === 'catalog' ? `catalog:${filter ?? 'all'}` : page.kind}
      depth={page.kind === 'catalog' ? 0 : 1}
    >
      {page.kind === 'custom' ? (
        <MobileMcpCustomServerPage
          onUnsavedChange={props.onUnsavedChange}
          onAskDiscard={props.onAskDiscard}
          client={props.client}
          hostName={props.hostName}
          taken={taken}
          preset={page.preset}
          online={props.online}
          banner={props.banner}
          onCancel={showCatalog}
          onAdded={(addedServers) => {
            if (!open.current) {
              return
            }
            if (addedServers.length === 1 && addedServers[0]) {
              props.onOpen(addedServers[0])
            } else if (addedServers.length > 1) {
              props.onAddedMany(addedServers)
            }
          }}
        />
      ) : page.kind === 'filter' ? (
        <FilterPage
          labels={categoryLabel}
          picked={filter}
          onPick={setFilter}
          onDone={showCatalog}
        />
      ) : (
        <>
          <SheetHeader
            title={t('mcpServers.addTitle', 'Add an MCP server')}
            subtitle={props.hostName}
            leadingButton={
              <NavBarButton
                icon={X}
                accessibilityLabel={t('common.close', 'Close')}
                onPress={props.onClose}
              />
            }
          />
          {props.banner}
          <SettingsSection first separatorInset={LIST_LEADING_INSET}>
            <ListRow
              title={t('mcpServers.customServer', 'Custom server')}
              subtitle={t('mcpServers.customServerLine', 'URL, command or pasted config')}
              leading={<Plus size={18} color={colors.textMuted} />}
              navigates
              disabled={!props.online || adding !== null}
              onPress={() => {
                setFailed(null)
                setPage({ kind: 'custom' })
              }}
            />
          </SettingsSection>
          {shown.length === 0 ? (
            <MobileNoMatchState
              message={t('mcpServers.noMatch', 'No app matches “{{query}}”.', {
                query: query.trim()
              })}
            />
          ) : (
            <SettingsSection
              title={t('mcpServers.apps', 'Apps')}
              separatorInset={LIST_LEADING_INSET}
            >
              {shown.map((entry) => (
                <CatalogRow
                  key={entry.id}
                  entry={entry}
                  added={onHost(entry) !== undefined}
                  busy={adding === entry.id}
                  // The add whose answer was lost did go through once the app is listed.
                  problem={
                    failed?.id === entry.id && !(failed.lost && onHost(entry)) ? failed.text : null
                  }
                  online={props.online}
                  onPress={() => pick(entry)}
                />
              ))}
            </SettingsSection>
          )}
          <SheetPageSearchScroll query={query} />
          <View style={{ height: barHeight }} />
        </>
      )}
    </PushLevels>
  )
}

function CatalogRow(props: {
  entry: McpServerCatalogEntry
  added: boolean
  busy: boolean
  /** Why adding it failed, shown on the row that was tapped. */
  problem: string | null
  online: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { entry, added, busy, problem } = props
  return (
    <ListRow
      leading={<AppLogo slug={entry.id} />}
      title={entry.name}
      subtitle={problem ?? botMcpAppLine(entry, t)}
      subtitleColor={problem ? colors.statusRed : undefined}
      subtitleLines={problem ? 3 : 1}
      value={added ? t('mcpServers.added', 'Added') : undefined}
      navigates={!busy}
      accessory={busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : undefined}
      busy={busy}
      disabled={!props.online && !added}
      onPress={props.onPress}
    />
  )
}

function FilterPage(props: {
  labels: Record<McpServerCatalogCategory, string>
  picked: McpServerCatalogCategory | null
  onPick: (category: McpServerCatalogCategory | null) => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const choice = (value: McpServerCatalogCategory | null, label: string) => (
    <ListRow
      key={value ?? 'all'}
      title={label}
      selected={props.picked === value}
      onPress={() => props.onPick(value)}
    />
  )
  return (
    <>
      <SheetHeader
        title={t('mcpServers.filter', 'Filter')}
        trailing={{ label: t('common.done', 'Done'), onPress: props.onDone }}
      />
      <SettingsSection first radioGroup>
        {choice(null, t('mcpServers.allApps', 'All apps'))}
        {MCP_SERVER_CATALOG_CATEGORIES.filter((category) =>
          MCP_SERVER_CATALOG.some((entry) => entry.category === category)
        ).map((category) => choice(category, props.labels[category]))}
      </SettingsSection>
    </>
  )
}
