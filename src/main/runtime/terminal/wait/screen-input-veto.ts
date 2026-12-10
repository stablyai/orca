import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalRowMetadata } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { isAntigravityScreenInputVeto } from './antigravity-readiness-screen'
import { isAiworkGateScreen } from './aiwork-terminal-readiness'
import { isOmpOverlayScreen } from './omp-terminal-readiness'

/** An agent's grid as painted on its own PTY, and whether that is the alternate screen. */
export type RuledScreen = {
  lines: readonly string[]
  alternateScreen: boolean
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

/** Screen vetoes override title, hook, OSC 7501 and quiet evidence when an overlay, plan review or startup splash owns input. */
const SCREEN_INPUT_VETOES: Partial<Record<TuiAgent, (screen: RuledScreen) => boolean>> = {
  antigravity: isAntigravityScreenInputVeto,
  omp: isOmpOverlayScreen,
  aiwork: isAiworkGateScreen
}

/** Whether the agent's live screen refuses input; null with no veto rule or no trustworthy screen. */
export function readScreenInputVeto(
  agent: TuiAgent | null | undefined,
  readScreen: () => RuledScreen | null
): boolean | null {
  const veto = agent ? SCREEN_INPUT_VETOES[agent] : undefined
  const screen = veto ? readScreen() : null
  return veto && screen ? veto(screen) : null
}
