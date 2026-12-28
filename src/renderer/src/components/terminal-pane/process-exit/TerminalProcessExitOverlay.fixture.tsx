import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TerminalProcessExitOverlay } from './TerminalProcessExitOverlay'

const noop = (): void => {}

export const inputClosed = defineFixture({
  width: 560,
  render: () => (
    <div className="relative h-60 bg-background">
      <TerminalProcessExitOverlay
        processExit={{ paneId: 1, reason: 'input-closed', startup: null, ptyId: 'pty-1' }}
        onRestart={noop}
        onClose={noop}
      />
    </div>
  )
})
