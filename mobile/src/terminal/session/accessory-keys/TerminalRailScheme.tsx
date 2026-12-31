import type { ReactNode } from 'react'
import { isTerminalBackgroundLight } from '#shared/terminal-themes/terminal-title-contrast'
import { GroundColorSchemeContext } from '../../../theme/use-mobile-color-scheme'
import { useTerminalRailGround, type TerminalRailController } from './terminal-rail-ground'

/** Draws `children` to read on the terminal's colour beside the strip, which can be dark in a light app. */
export function TerminalRailScheme(props: {
  controller: TerminalRailController
  children: ReactNode
}) {
  const ground = useTerminalRailGround(props.controller)
  const scheme = ground === null ? null : isTerminalBackgroundLight(ground) ? 'light' : 'dark'
  return <GroundColorSchemeContext value={scheme}>{props.children}</GroundColorSchemeContext>
}
