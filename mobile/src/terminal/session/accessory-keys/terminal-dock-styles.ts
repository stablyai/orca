import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'
import { composerInputStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { uiColorsForScheme } from '../../../ui/theme/use-ui-colors'

// A key is a compact 32 control in a 46 row (Paper's one-line row), 8 between keys.
const KEY_HEIGHT = 32
const KEY_ROW_HEIGHT = 46
const KEY_GAP = 8

/** An arrow segment's touch box: the row's height, and halfway into the gap on the cluster's ends. */
export const TERMINAL_ARROW_HIT_SLOP = {
  top: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  bottom: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2
} as const

/** Grows each 32 pt key to the row's height and halfway into its neighbours' gaps. */
export const TERMINAL_KEY_HIT_SLOP = {
  top: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  bottom: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  left: KEY_GAP / 2,
  right: KEY_GAP / 2
} as const

// The session dock (session/MobileSessionCommandDock.tsx) still styles through a sheet; its
// colours are Paper's.
export const terminalDockStylesSheet = themedStyleSheet((_colors, scheme) => ({
  dock: {
    zIndex: 20,
    paddingTop: spacing.sm,
    backgroundColor: uiColorsForScheme(scheme).background
  },
  inputBar: {
    ...composerInputStylesSheet.resolve(scheme).pillBox,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm
  },
  // The phone toolbar's mic and keyboard, pinned at the pill's end.
  toolbarTrailing: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  // The phone's live field takes keystrokes unseen: still focusable, so never display none.
  // Full width: Chromium puts the caret of a zero-width input at 0, so Android typed text backwards.
  hiddenLiveField: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    opacity: 0,
    overflow: 'hidden'
  }
}))
