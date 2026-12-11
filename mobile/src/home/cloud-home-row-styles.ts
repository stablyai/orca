import { StyleSheet } from 'react-native'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

// Home's Cloud rows lead with a square tile (cloud workspaces, cloud bots); upstream's home list has
// no tiles any more, so the Cloud section owns them. Values match the list's row and title rhythm.
const TILE_SIZE = 30
// Where a row's title starts in home-list-styles, so the tile sits on the title like the status column.
const ROW_TEXT_TOP = 9

export const cloudHomeRowStylesSheet = themedStyleSheet((colors) => ({
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    marginTop: ROW_TEXT_TOP,
    borderRadius: radii.tile,
    // A translucent wash: bgRaised matches the group's sheetGroup in dark, so it would not show.
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Hairlines start where a tiled row's text does (the row's gap is spacing.md).
  tileSeparator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: LIST_ROW_PADDING + TILE_SIZE + spacing.md
  }
}))
