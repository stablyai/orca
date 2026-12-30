// Host ⋯ › MCP servers: the host's own list, a server's page pushed over it, its Workspaces pushed
// over that, and Add and Sign in as sheets. Shown only when the host lists mcp-servers.v1 (an older
// host doesn't).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Keyboard, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router'
import { Server } from 'lucide-react-native'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../src/shared/mcp-servers/mcp-servers'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import {
  MobileLoadErrorState,
  MobileOfflineState,
  MobileStateView
} from '../components/feedback/MobileStateView'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../components/host-connection/HostOfflineBanner'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { SheetPageScroll } from '../components/nav-bar/sheet-page-scroll'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { firstParam } from '../navigation/route-param-reader'
import { useBackClaim } from '../navigation/use-back-claim'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { layout } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import {
  useHostScreenConnection,
  useHostConnectionInputs
} from '../transport/connection/client-context-connection-metrics'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import { McpPageFrame } from './McpPageFrame'
import { MobileMcpAddSheet } from './MobileMcpAddSheet'
import { MobileMcpServerList } from './MobileMcpServerList'
import { MobileMcpServerPage } from './MobileMcpServerPage'
import { MobileMcpSignInSheet } from './MobileMcpSignInSheet'
import { MobileMcpWorkspacesPage } from './MobileMcpWorkspacesPage'
import type { PhoneMcpServer } from './mcp-server-operations'
import { useMcpServerActions } from './use-mcp-server-actions'
import { useMcpServersData } from './use-mcp-servers-data'
import { useMcpHostBotsEnabled } from './use-mcp-host-bots-enabled'
import { useMcpHostName } from './use-mcp-host-name'

export function MobileMcpServersScreen() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const executionHost = useWorkspaceExecutionHost()
  const { client, state: connState, workspaceServer } = useWorkspaceClient(hostId)
  const online = connState === 'connected'
  const pairedHostName = useMcpHostName(hostId)
  const hostName = workspaceServer?.name?.trim() || pairedHostName
  const forceReconnect = useForceReconnect()
  const { statusPending, statusReadable } = useHostProtocolGates()
  const capable = useRouteCapability(MCP_SERVERS_RUNTIME_CAPABILITY)
  const botsCapable = useRouteCapability(BOTS_MOBILE_RUNTIME_CAPABILITY)
  const showBotsHint = useMcpHostBotsEnabled(hostId, client, capable && botsCapable, executionHost)
  const data = useMcpServersData(hostId, client, capable, { executionHost, online })
  const { message, action, showToast, showActionToast, dismissToast } = useTransientToast()
  const [footerHeight, setFooterHeight] = useState(0)
  const actions = useMcpServerActions({
    client,
    list: data.list,
    applyServer: data.applyServer,
    applyAgentFiles: data.applyAgentFiles,
    showToast: showActionToast,
    t
  })
  const pager = useOptionPager<'server'>()
  const workspacesPager = useOptionPager<'workspaces'>()
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const [signingIn, setSigningIn] = useState<PhoneMcpServer | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const servers = data.list?.servers ?? []
  const found = servers.find((server) => server.id === openedId) ?? null
  // A removed server's page keeps its last read while it slides away.
  const [lastOpened, setLastOpened] = useState<PhoneMcpServer | null>(null)
  if (found && found !== lastOpened) {
    setLastOpened(found)
  }
  const opened = openedId === null ? null : (found ?? lastOpened)
  const workspaceNames = useMemo(
    () =>
      data.workspacesLoaded
        ? new Map(data.workspaces.map((workspace) => [workspace.key, workspace.name]))
        : null,
    [data.workspaces, data.workspacesLoaded]
  )
  // A server removed here or elsewhere takes its page with it.
  const gone = openedId !== null && data.list !== null && found === null
  const { close: closeServer } = pager
  const { forget: forgetWorkspaces } = workspacesPager
  useEffect(() => {
    if (gone) {
      forgetWorkspaces()
      closeServer()
    }
  }, [gone, closeServer, forgetWorkspaces])
  // A sheet opens only once the one before it has gone: iOS refuses a second presentation mid-close.
  const signInAfterAdd = useRef<PhoneMcpServer | null>(null)

  const reconnect = useMemo(
    () =>
      hostId && !workspaceServer && forceReconnect
        ? () => void forceReconnect(hostId)
        : client
          ? () => client.notifyForeground('focus')
          : null,
    [client, forceReconnect, hostId, workspaceServer]
  )
  const lastConnectedAt = client?.getLastConnectedAt() ?? null
  const offlineBanner = useHostOfflineBanner({
    client,
    connState,
    lastConnectedAt,
    // Only a first connect that failed is sure: a resume or a brief drop reads as disconnected too.
    outage: connState === 'disconnected' && lastConnectedAt === null,
    forceReconnect: reconnect,
    hasData: data.list !== null || adding,
    asOf: data.listUpdatedAt
  })
  const banner = offlineBanner ? (
    <HostOfflineBanner
      hostName={hostName}
      offline={offlineBanner.offline}
      asOf={data.list !== null ? offlineBanner.asOf : null}
      onRetry={offlineBanner.retry}
    />
  ) : null

  const onRefresh = useCallback(() => {
    if (!capable || !online || refreshing) {
      return
    }
    setRefreshing(true)
    void data.reread(true).finally(() => setRefreshing(false))
  }, [capable, data.reread, online, refreshing])

  const open = (server: PhoneMcpServer) => {
    // The new page may have a button where the last change's toast stands.
    dismissToast()
    setOpenedId(server.id)
    pager.open('server')
  }
  const askDiscard = (discard: () => void) => {
    Keyboard.dismiss()
    actions.ask({
      title: t('files.filePreviewScreen.discardTitle', 'Discard changes?'),
      message: t('files.filePreviewScreen.discardMessage', 'Unsaved edits will be lost.'),
      confirmLabel: t('files.filePreviewScreen.discard', 'Discard'),
      cancelLabel: t('automations.mobile.keepEditing', 'Keep editing'),
      destructive: true,
      onConfirm: discard
    })
  }
  useBackClaim(() => {
    if (workspacesPager.page) {
      workspacesPager.close()
    } else if (pager.page) {
      pager.close()
    } else {
      return false
    }
    return true
  })

  // Only claim MCP servers are unavailable once connected status is readable and settled.
  const provenUnavailable = !capable && online && !statusPending && statusReadable
  const connectionInputs = useHostConnectionInputs(hostId)
  const showList = data.list !== null && !provenUnavailable

  const { waiting, onReconnect } = useHostScreenConnection(
    connState,
    connectionInputs,
    t,
    showList ? undefined : hostId,
    reconnect
  )
  const list = (
    <McpPageFrame
      title={t('mcpServers.title', 'MCP servers')}
      subtitle={hostName}
      banner={banner}
      refreshing={refreshing}
      onRefresh={showList ? onRefresh : undefined}
      canRefresh={online}
      onBack={() => router.back()}
      fill={!showList}
    >
      {showList ? (
        <MobileMcpServerList
          servers={servers}
          discovered={data.discovered}
          problems={data.problems}
          agents={data.agents}
          workspaceNames={workspaceNames}
          online={online}
          onOpen={open}
          onAdd={() => setAdding(true)}
          onMove={actions.move}
          onCopy={actions.copy}
        />
      ) : provenUnavailable ? (
        <MobileStateView
          icon={Server}
          title={t('mcpServers.unavailable', 'MCP servers aren’t on {{host}}', { host: hostName })}
        />
      ) : !online ? (
        waiting ? (
          <MobileStateView
            loading
            title={t('mcpServers.connecting', 'Connecting to {{host}}…', { host: hostName })}
          />
        ) : (
          <MobileOfflineState hostName={hostName} onReconnect={onReconnect} />
        )
      ) : data.listError ? (
        <MobileLoadErrorState error={data.listError} onRetry={() => void data.reread(true)} />
      ) : (
        <MobileStateView loading title={t('mcpServers.reading', 'Reading MCP servers…')} />
      )}
    </McpPageFrame>
  )

  const serverPage =
    opened && data.list ? (
      <OptionPager
        pager={workspacesPager}
        fill
        main={
          <MobileMcpServerPage
            client={client}
            server={opened}
            list={data.list}
            agents={data.agents}
            agentsFailed={data.agentsFailed}
            workspaceNames={workspaceNames}
            online={online}
            banner={banner}
            actions={actions}
            onBack={pager.close}
            onWorkspaces={() => {
              dismissToast()
              workspacesPager.open('workspaces')
            }}
            onFooterHeight={setFooterHeight}
            onSignIn={() => setSigningIn(opened)}
          />
        }
        page={
          workspacesPager.page ? (
            <MobileMcpWorkspacesPage
              server={opened}
              workspaces={data.workspaces}
              workspacesLoaded={data.workspacesLoaded}
              showBotsHint={showBotsHint}
              online={online}
              banner={banner}
              onBack={workspacesPager.close}
              onChange={(workspaces, base) => actions.setWorkspaces(opened, workspaces, base)}
            />
          ) : null
        }
      />
    ) : null

  return (
    // The page stays outside the sheets' host, which moves its children into a Modal while one shows.
    <>
      <View style={styles.page}>
        <OptionPager pager={pager} fill main={list} page={pager.page ? serverPage : null} />
        <TransientToast
          message={message}
          action={action}
          bottomInset={Math.max(footerHeight, insets.bottom)}
        />
      </View>
      <BottomDrawerModalHost>
        <BottomDrawer
          visible={adding}
          dismissible={!unsaved}
          onClose={() => setAdding(false)}
          onAfterClose={() => {
            setSigningIn(signInAfterAdd.current)
            signInAfterAdd.current = null
          }}
          fillAvailable
          contentScrollable={false}
          dragContentToDismiss={false}
        >
          <View style={styles.sheet}>
            <SheetPageScroll style={styles.scroll} inset={layout.groupInset}>
              <MobileMcpAddSheet
                onUnsavedChange={setUnsaved}
                onAskDiscard={askDiscard}
                client={client}
                hostName={hostName}
                servers={servers}
                online={online}
                banner={banner}
                onClose={() => setAdding(false)}
                onOpen={(server) => {
                  setAdding(false)
                  data.applyServer(server)
                  open(server)
                  if (
                    !server.keyMissing &&
                    server.signIn &&
                    server.signIn.state !== 'signed-in' &&
                    server.transport === 'http'
                  ) {
                    signInAfterAdd.current = server
                  }
                }}
                onAddedMany={(addedServers) => {
                  setAdding(false)
                  data.applyServers(addedServers)
                  showToast(
                    t('mcpServers.addedMany', 'Added {{count}} servers', {
                      count: addedServers.length
                    })
                  )
                }}
              />
            </SheetPageScroll>
          </View>
        </BottomDrawer>
        <MobileMcpSignInSheet
          client={client}
          server={signingIn}
          hostName={hostName}
          online={online}
          onClose={() => setSigningIn(null)}
          onSignedIn={(server) => {
            setSigningIn(null)
            void data.reread()
            showToast(t('mcpServers.signedInTo', 'Signed in to {{app}}', { app: server }))
          }}
        />
        <ConfirmModal
          visible={actions.confirm !== null}
          title={actions.confirm?.title ?? ''}
          message={actions.confirm?.message}
          confirmLabel={actions.confirm?.confirmLabel}
          cancelLabel={actions.confirm?.cancelLabel}
          destructive={actions.confirm?.destructive}
          onCancel={actions.closeConfirm}
          onConfirm={() => {
            const confirmed = actions.confirm
            actions.closeConfirm()
            confirmed?.onConfirm()
          }}
        />
      </BottomDrawerModalHost>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  // Out to the sheet's edges, so its pages slide the full width.
  sheet: { flex: 1, marginHorizontal: -layout.groupInset },
  scroll: { flex: 1 }
}))
