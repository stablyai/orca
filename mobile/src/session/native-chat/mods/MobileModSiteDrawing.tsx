import type { ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import type { ModPaneNode } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileModEngineContext, MobileModTree } from './MobileModTree'
import type { MobileModAct } from './mobile-mod-site-store'
import { stylesSheet } from './mobile-mod-styles'

export type MobileModSiteDrawingProps = {
  component: string
  instanceId: string
  tree: ModPaneNode
  act: MobileModAct
  /** The app's own drawing, which the tree may place inside its own. */
  own: ReactNode
  style?: StyleProp<ViewStyle>
}

export function MobileModSiteDrawing({
  component,
  instanceId,
  tree,
  act,
  own,
  style
}: MobileModSiteDrawingProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <MobileModEngineContext value={own}>
      <View testID={`mod-site:${component}`} style={[styles.site, style]}>
        <MobileModTree tree={tree} paneId={instanceId} act={act} />
      </View>
    </MobileModEngineContext>
  )
}
