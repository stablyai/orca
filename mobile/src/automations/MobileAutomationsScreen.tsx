import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRef, useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { normalizeExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { firstParam } from '../navigation/route-param-reader'
import { HostUpdateServerContext } from '../host-update-notice/HostUpdateNotice'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { NavBar, NavBarTitleButton } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { useBottomDrawerFollowUp } from '../components/bottom-drawer/use-bottom-drawer-follow-up'
import { useReachableServerClients } from '../worktree/execution-hosts/use-reachable-server-clients'
import { useHostPickerSearch } from '../host-catalog/selection/use-connected-host-picker'
import { useAutomationServer } from './use-automation-server'
import { hostStackRouteHref } from '../navigation/host-stack-navigation'
import { automationsPageRoute } from './use-open-mobile-automations'
import { AutomationManager } from './AutomationManager'
import { leaveThrough, type AutomationLeaveGuard } from './AutomationEditorNavigation'
import { automationStylesSheet } from './automation-styles'
import { useThemedStyles } from '../theme/themed-styles'

export function MobileAutomationsScreen() {
  const styles = useThemedStyles(automationStylesSheet)
  const t = useMobileTranslation()
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    new?: string | string[]
    automation?: string | string[]
    run?: string | string[]
    runs?: string | string[]
    server?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  // Spent once the user picks another host, so switching back doesn't reopen the editor.
  const [creating, setCreating] = useState(firstParam(params.new) === '1')
  const [opening, setOpening] = useState(firstParam(params.automation) || undefined)
  const runs = firstParam(params.runs) === '1'
  // Opened on a target, as Home's rows, Runs and + do: Back returns where it came from.
  const [rooted] = useState(creating || runs || opening !== undefined)
  const { client } = useHostClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const { servers, serverClients } = useReachableServerClients(client, hostCapabilities)
  const host = useHostProfile(hostId)
  const hostTitle = useHostDisplay(host).title
  const [authority, setAuthority] = useState(firstParam(params.server) || 'paired')
  const [pickingHost, setPickingHost] = useState(false)
  const leaveGuard = useRef<AutomationLeaveGuard | null>(null)
  // A discard prompt may follow, so switch once the picker's sheet is gone.
  const hostPicker = useBottomDrawerFollowUp(() => setPickingHost(false))
  const automationServer = useAutomationServer({
    client,
    hostCapabilities,
    authority,
    listed: servers,
    listedClients: serverClients
  })
  const selected = automationServer.server
  const selectedClient = authority === 'paired' ? client : automationServer.client
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const hostOptions: PickerOption[] = [
    {
      value: 'paired',
      label: (host && hostTitle) || t('automations.mobile.pairedHost', 'Paired host')
    },
    ...(authority !== 'paired' && !selected
      ? [
          {
            value: authority,
            label: t(
              'automations.mobile.selectedServerUnavailable',
              'Selected server (unavailable)'
            ),
            disabled: true
          }
        ]
      : []),
    ...[...(automationServer.hidden && selected ? [selected] : []), ...(servers ?? [])].map(
      (server) => ({
        value: server.hostId,
        label: server.label,
        subtitle:
          server.relay === 'ready' ? undefined : t('automations.mobile.unavailable', 'Unavailable'),
        disabled: server.relay !== 'ready'
      })
    )
  ]
  const hostSearch = useHostPickerSearch(hostOptions.length)
  const title = t('automations.mobile.automations', 'Automations')
  // Keep the subtitle line blank, not generic, until the paired host's name loads.
  const hostLabel =
    authority === 'paired'
      ? host
        ? hostTitle
        : ''
      : hostOptions.find((option) => option.value === authority)?.label
  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      {/* A selected server is named in its update notices; its computer updates it. */}
      <HostUpdateServerContext.Provider
        value={authority === 'paired' ? undefined : selected?.label}
      >
        <AutomationManager
          key={`${hostId}:${authority}`}
          hostId={hostId}
          client={selectedClient}
          startInEditor={creating}
          startOnAutomation={opening}
          startOnRun={(opening && firstParam(params.run)) || undefined}
          leaveGuard={leaveGuard}
          startOnRuns={runs}
          rooted={
            rooted && hostId
              ? {
                  leave: () => router.back(),
                  // Pushed, not navigated: navigating to this same screen would only update its params.
                  openRuns: (automation) =>
                    router.push(
                      hostStackRouteHref(
                        automationsPageRoute(hostId, {
                          runs: true,
                          automation,
                          ...(authority === 'paired' ? {} : { server: authority })
                        })
                      )
                    )
                }
              : undefined
          }
          executionHost={
            authority === 'paired' ? undefined : (normalizeExecutionHostId(authority) ?? undefined)
          }
          renderHeader={(tabs, bar) =>
            bar.page ? (
              <NavBar
                grouped
                leading={
                  <NavBarButton
                    icon={ChevronLeft}
                    accessibilityLabel={t('automations.mobile.back', 'Back')}
                    onPress={bar.page.onBack}
                  />
                }
                title={bar.page.title}
                subtitle={bar.page.subtitle}
                trailing={bar.trailing}
              />
            ) : (
              <NavBar
                grouped
                leading={
                  <NavBarButton
                    icon={ChevronLeft}
                    accessibilityLabel={t('automations.mobile.back', 'Back')}
                    onPress={() => router.back()}
                  />
                }
                title={title}
                subtitle={hostLabel}
                center={
                  hostOptions.length > 1 ? (
                    <NavBarTitleButton
                      title={title}
                      subtitle={hostLabel}
                      onPress={() => setPickingHost(true)}
                      accessibilityLabel={t(
                        'automations.mobile.chooseHost',
                        'Automations on {{host}}, choose another host',
                        { host: hostLabel }
                      )}
                    />
                  ) : undefined
                }
                trailing={bar.trailing}
                accessory={tabs}
              />
            )
          }
        />
      </HostUpdateServerContext.Provider>
      <PickerModal
        visible={pickingHost}
        title={t('automations.mobile.host', 'Host')}
        options={hostOptions}
        {...hostSearch}
        selected={authority}
        onSelect={(next) => {
          if (next !== authority) {
            hostPicker.closeThen(() =>
              leaveThrough(leaveGuard, () => {
                setCreating(false)
                setOpening(undefined)
                setAuthority(next)
              })
            )
          }
        }}
        {...hostPicker.drawerProps}
      />
    </View>
  )
}
