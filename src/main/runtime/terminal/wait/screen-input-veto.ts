import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalRowMetadata } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { isAntigravityScreenInputVeto } from './antigravity-readiness-screen'
import { isOmpOverlayScreen } from './omp-terminal-readiness'
import { isStrongIdle } from './terminal-wait-detection'

/** An agent's grid as painted on its own PTY, and whether that is the alternate screen. */
export type RuledScreen = {
  lines: readonly string[]
  alternateScreen: boolean
  tailRows?: readonly RuntimeTerminalRowMetadata[]
  /** Verified from live emulator cells when a Hermes idle composer shows an unaccepted ghost suggestion. */
  hermesGhostSuggestionReady?: boolean
}

/** Screen vetoes override title, hook and quiet evidence when an overlay or startup splash owns input. */
const SCREEN_INPUT_VETOES: Partial<
  Record<TuiAgent, (screen: RuledScreen, caughtUp: boolean) => boolean>
> = {
  // Full-screen mode paints the real composer on the same alt buffer as the sign-in splash.
  antigravity: (screen, caughtUp) =>
    isAntigravityScreenInputVeto(
      caughtUp && screen.alternateScreen && isAntigravityStrongIdleComposer(screen)
        ? { ...screen, alternateScreen: false }
        : screen
    ),
  omp: isOmpOverlayScreen
}

/** Whether the agent's live screen refuses input; null with no veto rule or no trustworthy screen. */
export function readScreenInputVeto(
  agent: TuiAgent | null | undefined,
  readScreen: () => RuledScreen | null,
  readCaughtUp: () => RuledScreen | null
): boolean | null {
  const veto = agent ? SCREEN_INPUT_VETOES[agent] : undefined
  const screen = veto ? readScreen() : null
  return veto && screen ? veto(screen, readCaughtUp() !== null) : null
}

function isAntigravityStrongIdleComposer(screen: RuledScreen): boolean {
  const verdict = evaluateAgentStateRules('antigravity', { readScreenLines: () => screen.lines })
  return verdict !== null && isStrongIdle(verdict)
}
