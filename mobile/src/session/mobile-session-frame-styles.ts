import { StyleSheet } from 'react-native'

import { themedStyleSheet } from '../theme/themed-styles'

export const mobileSessionFrameStylesSheet = themedStyleSheet((colors) => ({
  // Every tab sits on the chat's ground; only the terminal pane draws its own.
  container: {
    flex: 1,
    backgroundColor: colors.chatCanvas
  },
  sessionContentRow: {
    flex: 1,
    flexDirection: 'row'
  },
  sessionContentMain: {
    flex: 1,
    minWidth: 0
  },
  // Over the dock, which has a layer of its own, and over what a chat shows behind the header.
  pendingTabPage: {
    ...StyleSheet.absoluteFill,
    top: '-100%',
    zIndex: 30,
    backgroundColor: colors.chatCanvas
  },
  sessionChrome: {
    backgroundColor: colors.chatCanvas
  },
  contentFrame: {
    flex: 1,
    minHeight: 0
  },
  liveRegion: {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    opacity: 0
  },
  terminalFrame: {
    flex: 1,
    minHeight: 0,
    position: 'relative',
    overflow: 'hidden'
  },
  terminalFrameCovered: { position: 'absolute', top: 0, left: 0, opacity: 0 },
  terminalPane: {
    ...StyleSheet.absoluteFill
  },
  terminalPaneHidden: {
    opacity: 0
  },
  terminalWebView: {
    flex: 1
  },
  markdownFrame: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.chatCanvas
  },
  browserFrame: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.chatCanvas
  },
  markdownEditor: {
    flex: 1,
    position: 'relative'
  }
}))
