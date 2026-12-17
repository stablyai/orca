import { describe, expect, it } from 'vitest'
import { ORCA_TERMINAL_IMAGE_VIEWER_ENV } from '../../../../shared/terminal/images/terminal-image-protocol'
import { runWithActiveRpcCaller } from '../../rpc/callers/active-call'
import {
  noteTerminalViewerSupport,
  terminalImageViewerSupported
} from './terminal-image-viewer-env'

const localCli = { caller: { kind: 'local-cli' as const } }

describe('terminalImageViewerSupported', () => {
  it('keeps a paired viewer terminal capability for a CLI launched inside it', () => {
    runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'peer' }, () =>
      noteTerminalViewerSupport('term_viewed', { [ORCA_TERMINAL_IMAGE_VIEWER_ENV]: '1' })
    )

    expect(terminalImageViewerSupported(localCli, 'term_viewed')).toBe(true)
    expect(terminalImageViewerSupported(localCli)).toBeUndefined()
  })

  it('records a paired viewer that cannot render images as remote without them', () => {
    runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'peer' }, () =>
      noteTerminalViewerSupport('term_viewed_no_images', {
        [ORCA_TERMINAL_IMAGE_VIEWER_ENV]: '0'
      })
    )

    expect(terminalImageViewerSupported(localCli, 'term_viewed_no_images')).toBe(false)
  })

  it('leaves genuinely local terminals and desktop launches unmarked', () => {
    runWithActiveRpcCaller({ kind: 'local-cli' }, () =>
      noteTerminalViewerSupport('term_local', { [ORCA_TERMINAL_IMAGE_VIEWER_ENV]: '1' })
    )
    runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'peer' }, () =>
      noteTerminalViewerSupport('term_local', {})
    )

    expect(terminalImageViewerSupported(localCli, 'term_local')).toBeUndefined()
    expect(
      terminalImageViewerSupported({ caller: { kind: 'desktop' } }, 'term_viewed')
    ).toBeUndefined()
  })
})
