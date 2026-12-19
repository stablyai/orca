import { useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import type { AgentSessionModPane } from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import { readModPaneTree } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModPaneNode } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { layout, pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileNativeChatSheetLinks } from '../transcript/message-actions/MobileNativeChatSheetLinks'
import { MobileModTree } from './MobileModTree'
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
  const [drawn, setDrawn] = useState<{ tree: ModPaneNode | null; failed: boolean } | null>(null)
  const size = useMemo(
    () => ({
      columns: modColumns(width - 2 * layout.screenInset),
      rows: Math.max(1, Math.floor((height * 0.6) / MOD_CELL_HEIGHT))
    }),
    [width, height]
  )
  useEffect(() => {
    let current = true
    void sites?.act({ action: 'render', paneId: pane.id, ...size }).then((result) => {
      if (current) {
        setDrawn((previous) =>
          result.status === 'ok'
            ? { tree: readModPaneTree(result.tree), failed: false }
            : { tree: previous?.tree ?? null, failed: true }
        )
      }
    })
    return () => {
      current = false
    }
  }, [sites, pane.id, size, revision])
  return (
    <>
      <SheetHeader title={pane.title || pane.plugin} subtitle={pane.plugin} onClose={onClose} />
      <View style={styles.paneBody}>
        {drawn?.failed ? (
          <Text style={styles.unsupportedText}>
            {t('chat.modPanes.drawFailed', 'This pane could not be drawn.')}
          </Text>
        ) : null}
        {drawn?.tree && sites ? (
          <MobileModTree tree={drawn.tree} paneId={pane.id} act={sites.act} />
        ) : null}
      </View>
    </>
  )
}
