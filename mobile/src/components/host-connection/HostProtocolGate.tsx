import { useEffect, useRef, type ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { useGlobalSearchParams, usePathname } from 'expo-router'
import { isRemoteExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { SETTINGS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import { firstParam } from '../../navigation/route-param-reader'
import { ScreenSideArea } from '../../layout/screen-side-area'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { HostSettingsChangeEventsContext } from '../../query/settings-query-signal'
import { HostProtocolCoveredContext, HostStatusGatesContext } from './host-protocol-gates-context'
import { ProtocolBlockScreen } from './ProtocolBlockScreen'

type Props = {
  hostId: string | undefined
  children: ReactNode
  /** For a route drawn over another screen: nothing shows while status is pending, not a spinner. */
  transparentWhilePending?: boolean
  /** Shown while status is pending, in place of the spinner. */
  pendingView?: ReactNode
  /** In place of the block screen, for a route that hands a blocked host to the host list. */
  blocked?: ReactNode
}

const NATIVE_HOST_ROUTE = /^\/h\/[^/]+\/edit$/

// Gate all /h/[hostId] UI together while leaving host list/other hosts usable.
export function HostProtocolGate({
  hostId,
  children,
  transparentWhilePending = false,
  pendingView,
  blocked: blockedView
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { client, state } = useHostClient(hostId)
  const gates = useHostStatusGates({ hostId, client, connState: state })
  const { compatVerdict, statusPending } = gates
  const resolvedHostIdRef = useRef<string | null>(null)
  const mountedHostIdRef = useRef<string | null>(null)
  const hostKey = hostId ?? null
  const resolvedNow = state === 'connected' && client !== null && !statusPending
  const blocked = compatVerdict.kind === 'blocked'
  // A phone page route renders its cached build at once; its bridge holds desktop-bound frames until the verdict.
  // Edit, the wide native sidebar and remote workspaces (whose gates need the desktop's capabilities) still wait.
  const pathname = usePathname()
  const { executionHost } = useGlobalSearchParams<{ executionHost?: string | string[] }>()
  const { isWideLayout } = useResponsiveLayout()
  const pageRoute =
    !isWideLayout &&
    pathname !== '/new-workspace' &&
    !NATIVE_HOST_ROUTE.test(pathname) &&
    !isRemoteExecutionHostId(firstParam(executionHost))
  const pending = statusPending && resolvedHostIdRef.current !== hostKey && !pageRoute
  const holdBack = pending && mountedHostIdRef.current !== hostKey
  const covered = pending && !transparentWhilePending && pendingView === undefined

  // Latch committed outcomes only; discarded/replayed React renders cannot count as mounted.
  useEffect(() => {
    if (resolvedNow) {
      resolvedHostIdRef.current = hostKey
    }
    if (blocked) {
      // Block screen unmounts routes; later pending verdict cannot assume live tree to overlay.
      mountedHostIdRef.current = null
    } else if (!holdBack) {
      mountedHostIdRef.current = hostKey
    }
  })

  if (holdBack && (transparentWhilePending || pendingView !== undefined)) {
    return pendingView ?? null
  }
  if (holdBack) {
    // Hold new host routes until verdict so mount effects cannot send RPCs prematurely.
    return (
      <View style={styles.pending}>
        <ActivityIndicator
          color={colors.textSecondary}
          accessibilityLabel={t(
            'components.hostProtocolGate.checkingCompatibility',
            'Checking host compatibility'
          )}
        />
      </View>
    )
  }
  if (blocked) {
    return (
      blockedView ?? (
        <ScreenSideArea>
          <ProtocolBlockScreen verdict={compatVerdict} />
        </ScreenSideArea>
      )
    )
  }
  const settingsEventsSupported = gates.hostCapabilities.includes(
    SETTINGS_CHANGED_EVENT_RUNTIME_CAPABILITY
  )
  // Why: the host sidebar needs the same status fields; sharing the result avoids a second status.get per route.
  return (
    <HostStatusGatesContext.Provider value={gates}>
      <View style={styles.host}>
        <View
          style={styles.host}
          // Hide pending stack from TalkBack too; touch overlay alone does not block Android screen-reader navigation.
          importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
        >
          <HostSettingsChangeEventsContext.Provider value={settingsEventsSupported}>
            <HostProtocolCoveredContext value={covered}>{children}</HostProtocolCoveredContext>
          </HostSettingsChangeEventsContext.Provider>
        </View>
        {covered ? (
          // Cover mounted routes during pending status instead of destroying nested navigation.
          // Underlying mount effects still run, but await connected state and re-probe capabilities before newer-than-baseline calls.
          <View
            style={styles.pendingOverlay}
            // Overlay blocks in-tree touches only; native modal drawers live above it and remain interactive.
            pointerEvents="auto"
            accessibilityViewIsModal
          >
            <ActivityIndicator
              color={colors.textSecondary}
              accessibilityLabel={t(
                'components.hostProtocolGate.checkingCompatibility',
                'Checking host compatibility'
              )}
            />
          </View>
        ) : null}
      </View>
    </HostStatusGatesContext.Provider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pending: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase
  },
  // Stays mounted across the overlay toggling so the routes below keep their identity.
  host: {
    flex: 1
  },
  pendingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase,
    zIndex: 1000,
    elevation: 1000
  }
}))
