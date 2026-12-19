import { useContext, useMemo, useState } from 'react'
import { ScrollView, useWindowDimensions, View } from 'react-native'
import { layout } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileModPanes } from './MobileModPanes'
import { MobileModSite } from './MobileModSite'
import { MobileModSitesContext } from './mobile-mod-contexts'
import { stylesSheet } from './mobile-mod-styles'
import { MOD_CELL_HEIGHT, modColumns } from './mobile-mod-tree-style'

const MAX_BAND_ROWS = 16
const SCREEN_SHARE = 0.3

/** What mods draw above the composer (`AbovePrompt`), and the panes they opened; takes no room
 *  while there are none. */
export function MobileModBand({
  hidden,
  agentWorking = false,
  keyboardInset
}: {
  /** A prompt has the room, so its card is never pushed off by a mod. */
  hidden: boolean
  agentWorking?: boolean
  keyboardInset: number
}): React.JSX.Element | null {
  return useContext(MobileModSitesContext) && !hidden ? (
    <ModBand isWorking={agentWorking} keyboardInset={keyboardInset} />
  ) : null
}

function ModBand({
  isWorking,
  keyboardInset
}: {
  isWorking: boolean
  keyboardInset: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const { height } = useWindowDimensions()
  const [columns, setColumns] = useState<number | null>(null)
  const maxRows = Math.max(
    4,
    Math.min(MAX_BAND_ROWS, Math.floor((height * SCREEN_SHARE) / MOD_CELL_HEIGHT))
  )
  // The keyboard shrinks the box only, so opening it asks the mods for no new drawing.
  const maxHeight = Math.min(
    maxRows * MOD_CELL_HEIGHT,
    Math.max(4 * MOD_CELL_HEIGHT, (height - keyboardInset) * SCREEN_SHARE)
  )
  const props = useMemo(
    () =>
      columns === null
        ? null
        : {
            hasSurvey: false,
            isCollapsed: false,
            isWorking,
            maxRows,
            bodyColumns: columns,
            scroll: { offset: 0, bodyRows: maxRows },
            view: {}
          },
    [columns, isWorking, maxRows]
  )
  return (
    <>
      <View
        onLayout={({ nativeEvent }) => {
          const { width } = nativeEvent.layout
          // A hidden chat measures zero; it keeps the width it had.
          if (width > 0) {
            setColumns(modColumns(width - 2 * layout.screenInset))
          }
        }}
      />
      <MobileModPanes />
      <ScrollView
        testID="mod-band"
        style={{ maxHeight, flexGrow: 0, flexShrink: 0 }}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        <MobileModSite
          component="AbovePrompt"
          instanceId="above-prompt"
          props={props}
          columns={columns ?? undefined}
          style={[styles.inset, styles.bandContent]}
        />
      </ScrollView>
    </>
  )
}
