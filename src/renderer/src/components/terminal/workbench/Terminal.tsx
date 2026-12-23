import React from 'react'
import '@/components/terminal-pane/terminal-styles'
import { TerminalSurface } from './TerminalSurface'
import { useTerminalController } from './use-terminal-controller'

function Terminal(): React.JSX.Element | null {
  return <TerminalSurface controller={useTerminalController()} />
}

export default React.memo(Terminal)
