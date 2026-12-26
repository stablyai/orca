import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import type {
  AgentSessionModPane,
  AgentSessionModSurface
} from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import { readModPaneTree } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModPaneNode } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { layout, pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileNativeChatSheetLinks } from '../transcript/message-actions/MobileNativeChatSheetLinks'
import { MobileModTree } from './MobileModTree'
import type { MobileModAct } from './mobile-mod-site-store'
import {
  MobileModPanesContext,
  MobileModSitesContext,
  type MobileModPanes as Panes
} from './mobile-mod-contexts'
import { stylesSheet } from './mobile-mod-styles'
import { MOD_CELL_HEIGHT, modColumns } from './mobile-mod-tree-style'

/** One chip per pane a mod opened; a tap draws that pane in a sheet. */
export function MobileModPanes(): React.JSX.Element | null {
  const panes = useContext(MobileModPanesContext)
  return panes ? <ModPaneChips panes={panes} /> : null
}

function ModPaneChips({ panes }: { panes: Panes }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const [openId, setOpenId] = useState<string | null>(null)
  const open = panes.roster.panes.find((pane) => pane.id === openId) ?? null
  return (
    <View style={styles.paneRow}>
      {panes.roster.panes.map((pane) => (
        <Pressable
          key={pane.id}
          accessibilityRole="button"
          onPress={() => setOpenId(pane.id)}
          style={({ pressed }) => [styles.paneChip, pressed && pressedStyle]}
        >
          <Text style={styles.buttonLabel} numberOfLines={1}>
            {pane.title || pane.plugin}
          </Text>
        </Pressable>
      ))}
      <MobileNativeChatSheetLinks onClose={() => setOpenId(null)}>
        <BottomDrawer visible={open !== null} onClose={() => setOpenId(null)}>
          {open ? (
            <ModPane
              key={open.id}
              pane={open}
              revision={panes.revisionOf(open.id)}
              onClose={() => setOpenId(null)}
            />
          ) : null}
        </BottomDrawer>
      </MobileNativeChatSheetLinks>
    </View>
  )
}

type PaneDrawing = {
  tree: ModPaneNode | null
  failed: boolean
  /** Whose drawing it is, which its buttons must name. */
  surface: AgentSessionModSurface
}

/** The pane as its mod draws it for a phone, or for a desktop where it draws nothing for one. */
async function drawPane(
  act: MobileModAct,
  pane: { paneId: string; columns: number; rows: number }
): Promise<PaneDrawing> {
  let failed = false
  for (const surface of ['mobile', 'desktop'] as const) {
    const result = await act({ action: 'render', ...pane, surface })
    failed = result.status !== 'ok'
    const tree = result.status === 'ok' ? readModPaneTree(result.tree) : null
    if (failed || tree !== null) {
      return { tree, failed, surface }
    }
  }
  return { tree: null, failed, surface: 'mobile' }
}

function ModPane({
  pane,
  revision,
  onClose
}: {
  pane: AgentSessionModPane
  revision: number
  onClose: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const sites = useContext(MobileModSitesContext)?.store ?? null
  const { width, height } = useWindowDimensions()
  const [drawn, setDrawn] = useState<PaneDrawing | null>(null)
  const size = useMemo(
    () => ({
      columns: modColumns(width - 2 * layout.screenInset),
      rows: Math.max(1, Math.floor((height * 0.6) / MOD_CELL_HEIGHT))
    }),
    [width, height]
  )
  useEffect(() => {
    let current = true
    if (sites) {
      void drawPane(sites.act, { paneId: pane.id, ...size }).then((next) => {
        if (current) {
          setDrawn((previous) => (next.failed && previous ? { ...previous, failed: true } : next))
        }
      })
    }
    return () => {
      current = false
    }
  }, [sites, pane.id, size, revision])
  const surface = drawn?.surface ?? 'mobile'
  const act = useCallback<MobileModAct>(
    (operation) =>
      sites
        ? sites.act(
            operation.action === 'press' ||
              operation.action === 'input' ||
              operation.action === 'select'
              ? { ...operation, surface }
              : operation
          )
        : Promise.resolve({ status: 'not-running' }),
    [sites, surface]
  )
  return (
    <>
      <SheetHeader title={pane.title || pane.plugin} subtitle={pane.plugin} onClose={onClose} />
      <View style={styles.paneBody}>
        {drawn?.failed ? (
          <Text style={styles.unsupportedText}>
            {t('chat.modPanes.drawFailed', 'This pane could not be drawn.')}
          </Text>
        ) : null}
        {drawn?.tree && surface === 'desktop' ? (
          <Text style={styles.unsupportedText}>
            {t('chat.modPanes.madeForDesktop', 'Made for desktop: some buttons do nothing here')}
          </Text>
        ) : null}
        {drawn?.tree ? <MobileModTree tree={drawn.tree} paneId={pane.id} act={act} /> : null}
      </View>
    </>
  )
}
