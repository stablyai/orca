import React, { useEffect } from 'react'
import { TerminalSurface } from './TerminalSurface'
import { useTerminalController } from './use-terminal-controller'

let webglPrimed = false

function ensureTerminalWebglPrimed(): void {
  if (webglPrimed) {
    return
  }
  webglPrimed = true
  void import('@/lib/pane-manager/terminal-rendering/pane-webgl-renderer')
    .then(() => import('@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'))
    .then(({ primeTerminalWebglAddon }) => primeTerminalWebglAddon())
}

function Terminal(): React.JSX.Element | null {
  useEffect(() => {
    ensureTerminalWebglPrimed()
  }, [])
  return <TerminalSurface controller={useTerminalController()} />
}

export default React.memo(Terminal)
