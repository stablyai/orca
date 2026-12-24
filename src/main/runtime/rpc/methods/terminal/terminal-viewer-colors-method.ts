import { defineMethod } from '../../core'
import { normalizeColorQueryReplyColors } from '../../../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'
import {
  setPairedClientTheme,
  setPairedViewAttributes,
  setPairedViewerColors
} from '../../../terminal/view/terminal-view-attribute-store'
import { validateTerminalViewAttributes } from '../../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { TerminalSetViewerColors } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'

export const TERMINAL_VIEWER_COLORS_METHODS = [
  defineMethod({
    name: 'terminal.setViewerColors',
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalSetViewerColors,
    // The host-wide default for PTYs no paired client launched: headless hosts take the last pusher's, windowed hosts keep their own.
    // The PTYs this client pinned follow its own theme whichever client pushed last.
    handler: async (params, { pairedDeviceId, clientId }) => {
      const colors = normalizeColorQueryReplyColors(params.colors)
      const attributes = colors ? validateTerminalViewAttributes(params.attributes) : null
      const clientKey = pairedDeviceId ?? clientId
      if (colors) {
        setPairedViewerColors(colors)
        if (clientKey) {
          setPairedClientTheme(clientKey, colors, attributes)
        }
      }
      if (attributes) {
        setPairedViewAttributes(attributes)
      }
      return { applied: colors !== null }
    }
  })
]
