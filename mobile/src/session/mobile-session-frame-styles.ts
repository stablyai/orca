import { themedStyleSheet } from '../theme/themed-styles'

// What other areas' session panes still read through mobile-session-styles; the session's own
// frames are Paper classes on its views.
export const mobileSessionFrameStylesSheet = themedStyleSheet(() => ({
  markdownEditor: {
    flex: 1,
    position: 'relative'
  }
}))
