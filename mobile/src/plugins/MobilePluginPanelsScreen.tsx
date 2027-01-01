// Host ⋯ › Plugins: the panels this computer's plugins let a phone show, and one of them open.
// Shown only when the host lists plugins.mobile-panels.v1 (an older host doesn't).
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router'
import { Puzzle } from 'lucide-react-native'
import { PLUGIN_MOBILE_PANELS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/plugin-runtime-capabilities'
import type { PluginHostCallOutcome } from '#shared/plugins/frames/plugin-protocol'
import { ListRow } from '../components/list/ListRow'
import { MobileLoadErrorState, MobileStateView } from '../components/feedback/MobileStateView'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { firstParam } from '../navigation/route-param-reader'
import { useBackClaim } from '../navigation/use-back-claim'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useMobileNativeChatVisualFrameGrant } from '../session/native-chat/visual/use-mobile-native-chat-visual-frame-grant'
import {
  SettingsNavBar,
  SettingsScreen,
  SettingsSection,
  settingsScreenStylesSheet
} from '../settings/settings-screen-frame'
import { useThemedStyles } from '../theme/themed-styles'
import { hostConnectionEpoch } from '../query/host-status-query'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { MobilePluginPanelFrame } from './MobilePluginPanelFrame'
import {
  phonePanels,
  pluginListRead,
  pluginPanelAction,
  pluginPanelEntryRead,
  type PhonePluginPanel
} from './plugin-panel-operations'

type Read<T> =
  | { kind: 'loading' }
  | { kind: 'ready'; value: T }
  | { kind: 'failed'; error: unknown }

export function MobilePluginPanelsScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  // Plugins run on the paired Mac, even when a server executes the route's workspaces.
  const { client, state } = useHostClient(hostId)
  const online = state === 'connected'
  const capable = useRouteCapability(PLUGIN_MOBILE_PANELS_RUNTIME_CAPABILITY)
  const scripted = useMobileNativeChatVisualFrameGrant()
  const [list, setList] = useState<Read<PhonePluginPanel[]>>({ kind: 'loading' })
  const [round, setRound] = useState(0)
  const [opened, setOpened] = useState<PhonePluginPanel | null>(null)

  useEffect(() => {
    if (!client || !online || !capable) {
      return
    }
    let disposed = false
    setList((current) => (current.kind === 'ready' ? current : { kind: 'loading' }))
    pluginListRead
      .request(client, null)
      .then((raw) => phonePanels(pluginListRead.interpret(raw)))
      .then(
        (value) => !disposed && setList({ kind: 'ready', value }),
        (error: unknown) => !disposed && setList({ kind: 'failed', error })
      )
    return () => {
      disposed = true
    }
  }, [client, online, capable, round])

  useBackClaim(() => {
    if (!opened) {
      return false
    }
    setOpened(null)
    return true
  })

  if (opened && client) {
    return (
      <PanelPage panel={opened} client={client} online={online} onBack={() => setOpened(null)} />
    )
  }

  const title = t('plugins.title', 'Plugins')
  let body
  if (!capable && online) {
    body = (
      <MobileStateView
        icon={Puzzle}
        title={t('plugins.unavailable', 'Update Orca on this computer to see its plugins here')}
      />
    )
  } else if (!scripted) {
    body = (
      <MobileStateView
        icon={Puzzle}
        title={t('plugins.updateApp', 'Update Orca Mobile to see plugin panels')}
      />
    )
  } else if (!online) {
    body =
      state === 'connecting' || state === 'reconnecting' ? (
        <MobileStateView loading title={t('plugins.connecting', 'Connecting…')} />
      ) : (
        <MobileOfflineState />
      )
  } else if (list.kind === 'failed') {
    body = <MobileLoadErrorState error={list.error} onRetry={() => setRound((n) => n + 1)} />
  } else if (list.kind === 'loading') {
    body = <MobileStateView loading title={t('plugins.reading', 'Reading plugins…')} />
  } else if (list.value.length === 0) {
    body = (
      <MobileStateView
        icon={Puzzle}
        title={t('plugins.empty', 'No plugin on this computer shows a panel on the phone')}
        message={t(
          'plugins.emptyHint',
          'A plugin with a worker lists its panel here when its manifest sets "mobile": true.'
        )}
      />
    )
  } else {
    return (
      <SettingsScreen title={title} onBack={() => router.back()}>
        <SettingsSection first>
          {list.value.map((panel) => (
            <ListRow
              key={`${panel.pluginKey}/${panel.id}`}
              title={panel.title}
              subtitle={panel.pluginName === panel.title ? undefined : panel.pluginName}
              emphasis="content"
              navigates
              onPress={() => setOpened(panel)}
            />
          ))}
        </SettingsSection>
      </SettingsScreen>
    )
  }
  return (
    <FilledPage title={title} onBack={() => router.back()}>
      {body}
    </FilledPage>
  )
}

/** The bar, then a centred state (or a panel) filling the rest of the screen. */
function FilledPage({
  title,
  onBack,
  keepBack,
  children
}: {
  title: string
  onBack: () => void
  keepBack?: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(settingsScreenStylesSheet)
  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <SettingsNavBar title={title} onBack={onBack} keepBack={keepBack} />
      <View style={{ flex: 1 }}>{children}</View>
    </SafeAreaView>
  )
}

function PanelPage({
  panel,
  client,
  online,
  onBack
}: {
  panel: PhonePluginPanel
  client: NonNullable<ReturnType<typeof useHostClient>['client']>
  online: boolean
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const [read, setRead] = useState<{
    on: string
    entry: Read<{ html: string; sessionToken: string } | null>
  } | null>(null)
  const [round, setRound] = useState(0)
  // A session is bound to the connection that opened it, and a migration that stays connected is
  // still a new connection: it tells onStateChange and moves the epoch, not `online`.
  const subscribe = useCallback((notify: () => void) => client.onStateChange(notify), [client])
  const connection = useSyncExternalStore(subscribe, () => hostConnectionEpoch(client))
  const attempt = `${connection}#${round}`

  useEffect(() => {
    if (!online) {
      return
    }
    let disposed = false
    pluginPanelEntryRead
      .request(client, { pluginKey: panel.pluginKey, panelId: panel.id })
      .then((raw) => pluginPanelEntryRead.interpret(raw))
      .then(
        (value) => !disposed && setRead({ on: attempt, entry: { kind: 'ready', value } }),
        (error: unknown) => !disposed && setRead({ on: attempt, entry: { kind: 'failed', error } })
      )
    return () => {
      disposed = true
    }
  }, [attempt, client, online, panel])

  // An entry read on an earlier connection holds a token the desktop no longer honours: until the
  // new read lands the frame is gone, so nothing can call the host with it.
  const entry: Read<{ html: string; sessionToken: string } | null> =
    read?.on === attempt ? read.entry : { kind: 'loading' }

  const sessionToken = entry.kind === 'ready' ? entry.value?.sessionToken : undefined
  const callHost = useCallback(
    async (action: string, params: unknown): Promise<PluginHostCallOutcome> => {
      const raw = await pluginPanelAction.request(client, { sessionToken, action, params })
      return pluginPanelAction.interpret(raw).outcome
    },
    [client, sessionToken]
  )

  let body
  if (entry.kind === 'ready' && entry.value) {
    body = (
      <MobilePluginPanelFrame html={entry.value.html} title={panel.title} callHost={callHost} />
    )
  } else if (entry.kind === 'failed') {
    body = <MobileLoadErrorState error={entry.error} onRetry={() => setRound((n) => n + 1)} />
  } else if (entry.kind === 'ready') {
    body = (
      <MobileStateView
        icon={Puzzle}
        title={t('plugins.panelGone', 'This panel is no longer available on this computer')}
      />
    )
  } else {
    body = (
      <MobileStateView
        loading
        title={t('plugins.opening', 'Opening {{panel}}…', { panel: panel.title })}
      />
    )
  }
  // The panel is state on the Plugins route, so beside the computer's list only this Back leads to Plugins.
  return (
    <FilledPage title={panel.title} onBack={onBack} keepBack>
      {body}
    </FilledPage>
  )
}
