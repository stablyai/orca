import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { StyleSheet, View } from 'react-native'
import { useFocusEffect, useRouter } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useSideRailContent, useSideRailStrip } from '../../layout/side-rail'
import { spacing } from '../../theme/mobile-theme'
import {
  sameTerminalKeyRailToolbar,
  BRIDGE_TERMINAL_KEY_RAIL_GRANT,
  type BridgeTerminalToolbar,
  type BridgeTerminalKeyId,
  type BridgeTerminalKeyRail
} from '../bridge/native-capabilities/bridge-terminal-key'
import { TerminalKeyRail, terminalKeyRailKeys } from './terminal-key-rail'

const NO_RAIL_KEYS: BridgeTerminalKeyRail = []
/** Larger than the header's 36 pt circle: this Back is the one under the thumb. */
const RAIL_BACK_SIZE = 44
/** What Back takes from the top of the strip, padding included. */
const RAIL_BACK_HEIGHT = spacing.sm + RAIL_BACK_SIZE + spacing.xs

export type ShellKeyRail = {
  keys: BridgeTerminalKeyRail
  inputOwner: string | undefined
  toolbar: BridgeTerminalToolbar | undefined
  reportClaim: (claimed: boolean, inputOwner?: string, toolbar?: BridgeTerminalToolbar) => void
  /** Focused and not an overlay: the one screen that draws in the rail. */
  drawsRail: boolean
  /** The native stack had a screen to pop back to when this one took focus. */
  canPop: boolean
}

/**
 * The keys this shell screen's scrollable rail shows: when the window has one, the
 * page is open on the focused screen, was granted the rail, which only a session route is, and
 * claims it, which it does only while a terminal and its key row are on screen. Empty otherwise.
 */
export function useShellKeyRail(args: {
  /** The session on screen, or null while none is ready. A claim belongs to the one that made it. */
  sessionId: string | null
  overlay: boolean
  routeGrants: readonly string[]
}): ShellKeyRail {
  const { sessionId } = args
  const height = useSideRailStrip()?.height ?? null
  const [claim, setClaim] = useState<{
    sessionId: string | null
    inputOwner?: string
    toolbar?: BridgeTerminalToolbar
  } | null>(null)
  // Focus rather than mount: the stack keeps this screen mounted under whatever is pushed over it.
  // The stack below a focused screen holds still, so it is read once here rather than during render.
  const router = useRouter()
  const [focus, setFocus] = useState({ focused: false, canPop: false })
  useFocusEffect(
    useCallback(() => {
      setFocus({ focused: true, canPop: router.canGoBack() })
      return () => setFocus({ focused: false, canPop: false })
    }, [router])
  )
  const drawsRail = focus.focused && !args.overlay
  const took =
    sessionId !== null &&
    claim?.sessionId === sessionId &&
    drawsRail &&
    args.routeGrants.includes(BRIDGE_TERMINAL_KEY_RAIL_GRANT)
  const keys = useMemo(
    () => (took && height !== null ? terminalKeyRailKeys(height, claim?.toolbar) : NO_RAIL_KEYS),
    [took, height, claim?.toolbar]
  )
  const reportClaim = useCallback(
    (claimed: boolean, inputOwner?: string, toolbar?: BridgeTerminalToolbar) =>
      setClaim((previous) => {
        if (!claimed) {
          return null
        }
        // Equivalent init reassertions must not cancel a key already held on the rail.
        return previous?.sessionId === sessionId &&
          previous.inputOwner === inputOwner &&
          sameTerminalKeyRailToolbar(previous.toolbar, toolbar)
          ? previous
          : { sessionId, inputOwner, toolbar }
      }),
    [sessionId]
  )
  return {
    keys,
    inputOwner: claim?.inputOwner,
    toolbar: claim?.toolbar,
    reportClaim,
    drawsRail,
    canPop: focus.canPop
  }
}

/**
 * Draws the rail and tells the page which keys it holds, so the page drops just those. When the
 * screen can go back, Back sits at the top of the rail, under the status icons, with any keys
 * below it. It does what the edge swipe does: the page takes it while it claims Back (a sheet, a
 * draft, its own history), otherwise the native stack pops.
 */
export function usePublishedShellKeyRail(
  { keys, inputOwner, toolbar, drawsRail, canPop }: ShellKeyRail,
  bridge: {
    publishTerminalKeyRail: (keys: BridgeTerminalKeyRail) => void
    sendTerminalKey: (key: BridgeTerminalKeyId, inputOwner?: string) => boolean
    sendBack: () => boolean
  },
  back: { claimed: boolean; pop: () => unknown }
): void {
  const { publishTerminalKeyRail } = bridge
  useEffect(() => {
    publishTerminalKeyRail(keys)
  }, [publishTerminalKeyRail, keys])
  // Held, so a new bridge identity does not rebuild the node, which would show the rail again.
  const sendRef = useRef(bridge.sendTerminalKey)
  useLayoutEffect(() => {
    sendRef.current = bridge.sendTerminalKey
  }, [bridge.sendTerminalKey])
  // Held for the same reason, with the claim as of the latest render.
  const backRef = useRef(() => {})
  useLayoutEffect(() => {
    backRef.current = () => {
      if (!back.claimed || !bridge.sendBack()) {
        back.pop()
      }
    }
  })
  const showsBack = useSideRailStrip() !== null && drawsRail && (back.claimed || canPop)
  const node = useMemo(() => {
    const keyRail =
      keys.length > 0 ? (
        <TerminalKeyRail
          inputOwner={inputOwner}
          keys={keys}
          toolbar={toolbar}
          above={showsBack ? RAIL_BACK_HEIGHT : 0}
          onKey={(key) => sendRef.current(key, inputOwner)}
        />
      ) : null
    if (keyRail === null && !showsBack) {
      return null
    }
    // Always in the column, so Back coming or going never remounts the keys mid-press.
    return (
      <SideRailColumn onBack={showsBack ? () => backRef.current() : null}>{keyRail}</SideRailColumn>
    )
  }, [keys, inputOwner, toolbar, showsBack])
  useSideRailContent(node)
}

function SideRailColumn({
  onBack,
  children
}: {
  onBack: (() => void) | null
  children: ReactNode
}) {
  const t = useMobileTranslation()
  return (
    <View style={styles.column}>
      {onBack ? (
        <View style={styles.back}>
          <NavBarButton
            icon={ChevronLeft}
            size={RAIL_BACK_SIZE}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={onBack}
          />
        </View>
      ) : null}
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  column: { flex: 1 },
  back: {
    height: RAIL_BACK_HEIGHT,
    alignItems: 'center',
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs
  }
})
