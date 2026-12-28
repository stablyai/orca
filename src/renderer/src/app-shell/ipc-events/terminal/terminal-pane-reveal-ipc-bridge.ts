import { revealAgentPane } from '@/lib/workspace/activation/reveal-agent-pane'
import { revealTerminalPaneUntilShown } from '@/lib/workspace/activation/reveal-terminal-pane'
import { windowRevealTarget } from './terminal-pane-reveal-alias'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '@/store/index'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'

/** Host terminal IDs become prefixed client mirrors; chat aliases become their chat tab. */
function resolveWindowRevealTarget(target: TerminalPaneRevealTarget) {
  const host = parseExecutionHostId(target.executionHostId)
  const environmentId = host
    ? host.kind === 'runtime'
      ? host.environmentId
      : null
    : // Why: reveal only focuses a tab; a twin keeps the id the caller named.
      runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), target.worktreeId)
  return windowRevealTarget(target, environmentId)
}

export function registerTerminalPaneRevealIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRevealTerminalPane(async ({ requestId, ...target }) => {
      let revealed = false
      try {
        const reveal = resolveWindowRevealTarget(target)
        revealed = reveal.chat
          ? revealAgentPane(reveal.target)
          : await revealTerminalPaneUntilShown(reveal.target)
      } catch (error) {
        console.error('Failed to reveal terminal pane:', error)
      } finally {
        // Why: main holds the caller's RPC open until this reply, so a throw must still answer.
        window.api.ui.replyTerminalPaneReveal({ requestId, revealed })
      }
    })
  )
}
