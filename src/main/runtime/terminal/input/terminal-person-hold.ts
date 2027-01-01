import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  getDisplayPromptLifecycle,
  mapExplicitAgentStateToRuntimeTerminalStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { isAntigravityOscWaitClearedByScreen } from '../wait/antigravity-mail-screen-guard'
import { showsClaudeDialog } from '../wait/claude-open-dialog-hold'
import { isCodexInputElsewhere } from '../wait/codex-input-focus'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import type { AgentPromptPermissionGuards } from './agent-prompt-permission-guards'
import type { TerminalInput, TerminalInputDeps } from './terminal-input-contract'
import { isCurrentFirstPartyReport } from './terminal-command-paint-record'

/** What only a person can clear that a prompt typed now would land in. */
export type TerminalPersonHold = 'agent-interactive-prompt' | 'agent-unexpected-composer-text'

type TimedStatus = { status: AgentStatus | null; updatedAt: number }

/** Whether the question a pane's agent last reported is still open. Only something newer from the
 *  pane answers it; its report going stale does not. */
function isAgentQuestionUnanswered(pane: {
  agent: TuiAgent | null
  /** The pane's last hook status, whatever its age. */
  hook: TimedStatus | null
  pty: RuntimePtyWorktreeRecord | undefined
  title: TimedStatus | null | undefined
}): boolean {
  const { hook, pty, title } = pane
  const report = pty?.lastExplicitAgentStatus
  const printed =
    report && isCurrentFirstPartyReport(pty, report)
      ? {
          status: mapExplicitAgentStateToRuntimeTerminalStatus(report.state),
          updatedAt: report.updatedAt
        }
      : null
  const latest = hook && printed && printed.updatedAt > hook.updatedAt ? printed : (hook ?? printed)
  if (latest?.status !== 'permission') {
    return false
  }
  // Why: agents that print or fully report their turns say when a question ends, and may retitle under it.
  if (printed?.status === 'permission' || hookAuthority(pane.agent) === 'authoritative') {
    return true
  }
  return !title?.status || title.status === 'permission' || title.updatedAt <= latest.updatedAt
}

/** Claude posts no hook on Esc and rests its title under a question, so only its screen ends one. */
function isClaudeQuestionGone(
  { terminalScreens, trustedScreens }: TerminalInputDeps['screens'],
  ptyId: string
): boolean {
  const lines = terminalScreens.readLines(ptyId) ?? trustedScreens.read(ptyId)?.lines
  return lines !== undefined && !showsClaudeDialog(lines)
}

/** The open question or unsent draft a person left in the pane, however long it has been there. */
export async function readTerminalPersonHold(
  { records, screens, agents }: Pick<TerminalInputDeps, 'records' | 'screens' | 'agents'>,
  lifecycles: AgentPromptLifecycles,
  guards: AgentPromptPermissionGuards,
  inputHolds: Pick<
    TerminalInput['terminalInputHolds'],
    'isAwaitingUserInput' | 'readEditorOpen' | 'readMenuOpen'
  >,
  handle: string
): Promise<TerminalPersonHold | null> {
  const ptyId = agents.getTerminalAgentStatusPtyId(handle)
  const agent = agents.getPaneAgentForTuiIdle(ptyId)
  const readHook = () =>
    agents.getFreshExplicitAgentStatusForPty(handle, ptyId, { ignoreStaleness: true })
  const pty = records.ptysById.get(ptyId)
  // Why a provider's screen only then: each read is a round trip, and only the menu check, which fetches its own, needs it too.
  if (
    !screens.prefersProviderSnapshot(ptyId) ||
    (agent === 'claude' && readHook()?.status === 'permission') ||
    (agent === 'antigravity' &&
      (readHook()?.status === 'permission' || pty?.lastExplicitAgentStatus?.state === 'waiting'))
  ) {
    await screens.trustedScreens.catchUp(ptyId)
  }
  // Read before the checks below: a permission request can arrive while it fetches the screen.
  const menuOpen = await inputHolds.readMenuOpen(ptyId)
  const readNow = (): TerminalPersonHold | null => {
    const hook = readHook()
    const current = records.ptysById.get(ptyId)
    const antigravityOscCleared =
      agent === 'antigravity' &&
      isAntigravityOscWaitClearedByScreen({
        pty: current,
        hookJoin: agents.ptyHookRows.read(ptyId, handle),
        respawnedAt: lifecycles.explicitStatusFloor(ptyId),
        screenLines: screens.trustedScreens.read(ptyId)?.lines,
        ignoreStaleness: true
      })
    const unanswered =
      agent === 'claude'
        ? hook?.status === 'permission' && !isClaudeQuestionGone(screens, ptyId)
        : antigravityOscCleared
          ? false
          : isAgentQuestionUnanswered({
              agent,
              hook,
              pty: current,
              title: getDisplayPromptLifecycle(
                lifecycles.get(ptyId),
                records.terminalTitles.displayClear(ptyId)
              )
            })
    if (
      unanswered ||
      inputHolds.isAwaitingUserInput(ptyId) ||
      guards.refusesOnPermission(handle, ptyId) ||
      menuOpen
    ) {
      return 'agent-interactive-prompt'
    }
    if (agent === 'codex' && isCodexInputElsewhere(screens.terminalScreens, ptyId)) {
      return 'agent-interactive-prompt'
    }
    return guards.holdsUnsentDraft(ptyId) ? 'agent-unexpected-composer-text' : null
  }
  const held = readNow()
  if (held) {
    return held
  }
  // Read again after the look, for the same reason.
  return (await inputHolds.readEditorOpen(ptyId)) ? 'agent-unexpected-composer-text' : readNow()
}
