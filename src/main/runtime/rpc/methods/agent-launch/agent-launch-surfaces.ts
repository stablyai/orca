import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
/** Use ordinary user-facing terminal/chat creation; worker factories add redrive, mailbox and background-tab behavior.
 * The executor selects surface and prompt delivery; this factory supplies the wire-shaped runtime calls. */

import { callerLaunchSource } from '../../../../agent-launch/agent-started-telemetry'
import type { AgentLaunchSurfaceFactory } from '../../../../agent-launch/agent-launch-surface-factories'
import type { HostLaunchContext } from './agent-launch-host-context'
import { STARTUP_CWD_FALLBACK_SENTENCE } from '../../../../../shared/shell/launch/startup-cwd-fallback'
import { deliverTerminalAgentLaunchPrompt } from './agent-launch-terminal-prompt'
import { agentLaunchStructuredSurface } from './agent-launch-structured-surface'
import { toAgentLaunchPreferences } from '../../../../../shared/agent-launch/choices/agent-launch-preferences'
import { paneIdentity } from '../../../terminal/identity/runtime-terminal-pane-identity'
import {
  trackTerminalSpawnDispatch,
  type TerminalSpawnDispatch
} from '../../../../agent-launch/agent-launch-not-started'
import { AgentLaunchTabClosedError } from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import {
  agentLaunchMovesHostWindow,
  agentLaunchTabViewerRule,
  type AgentLaunchView
} from './agent-launch-tab-publication'

/** Replay-safe launches keep the nested attach in the same stable caller namespace as the launch. */
export function agentLaunchSurfaceFactory(
  context: HostLaunchContext,
  attachOperationId?: string,
  operationCallerKey?: string,
  // True when the launch shows its surface to the paired caller itself rather than to everyone.
  callerPresentsSurface = false,
  terminalSpawn: TerminalSpawnDispatch = trackTerminalSpawnDispatch(),
  // Read the early pane at spawn: publication and user close can finish after admission.
  view: AgentLaunchView = { early: null, presentation: undefined }
): AgentLaunchSurfaceFactory {
  const movesHostWindow = agentLaunchMovesHostWindow(context)
  const { early: earlyTab, presentation } = view
  const assertActive = context.agentLaunchPolicy?.assertActive
  return {
    createStructuredSession: agentLaunchStructuredSurface(
      context,
      !callerPresentsSurface &&
        (presentation === undefined || (presentation === 'focused' && movesHostWindow)),
      attachOperationId,
      operationCallerKey
    ),
    createTerminalAgent: async ({
      worktreeId,
      agent,
      startupPrompt,
      agentArgs,
      cwd,
      launchSource,
      paneKey,
      options,
      viewMode,
      accountEnv,
      signal
    }) => {
      assertActive?.()
      const launchPreferences = toAgentLaunchPreferences(options, agent)
      const attributedLaunchSource = callerLaunchSource(context, launchSource)
      // Plugin CLI prompts go through the programmatic prompt hook after the agent starts.
      const commandPrompt = context.agentLaunchPolicy?.deliverTerminalPromptAfterStart
        ? undefined
        : startupPrompt
      let promptRodeLaunchCommand = false
      const hasEarlyTab = earlyTab !== null
      if (earlyTab?.closedByUser()) {
        // The user closed its tab while it waited: nothing is spawned, and that is the answer.
        terminalSpawn.rethrow(new AgentLaunchTabClosedError())
      }
      const holder = await context.runtime.tabListHolderOf(`id:${worktreeId}`, context.callerScope)
      const created = context.runtime.createTerminal(`id:${worktreeId}`, {
        ...(holder ? { holder } : {}),
        // An agent launch the caller asked for (CLI, window or paired client) is the user's act.
        wslUserAct: true,
        ...(signal ? { signal } : {}),
        // Let the runtime build the configured launcher: agent ids are not commands (cursor uses cursor-agent).
        startupAgent: agent,
        terminalImageViewerSupported: terminalImageViewerSupported(context),
        // The runtime reports typed-line prompt carry; paste only when the command did not carry it.
        ...(commandPrompt
          ? {
              startupPrompt: commandPrompt,
              onStartupPromptCarry: (carried: boolean) => {
                promptRodeLaunchCommand = carried
              }
            }
          : {}),
        ...(agentArgs !== undefined ? { agentArgs } : {}),
        ...(cwd ? { cwd } : {}),
        // The model the user picked outranks configured args here too, as it does on a chat.
        ...(launchPreferences ? { launchPreferences } : {}),
        // A live reserved pane would be attached, not launched into, so the runtime refuses it.
        ...(paneKey ? { ...paneIdentity(paneKey), requireFreshPane: true } : {}),
        ...(attributedLaunchSource ? { launchSource: attributedLaunchSource } : {}),
        ...(viewMode ? { viewMode } : {}),
        ...(accountEnv ? { accountEnv: { ...accountEnv } } : {}),
        ...(presentation && (!movesHostWindow || !hasEarlyTab || presentation === 'background')
          ? { presentation: movesHostWindow ? presentation : ('background' as const) }
          : {}),
        ...(hasEarlyTab || !movesHostWindow ? { surfaceOwner: false as const } : {}),
        ...(earlyTab
          ? {
              agentLaunchViewer: () =>
                earlyTab.windowOwnsPresentation()
                  ? ('none' as const)
                  : agentLaunchTabViewerRule(context, presentation)
            }
          : {}),
        onPtySpawnDispatched: terminalSpawn.onPtySpawnDispatched
      })
      const terminal = await created.catch(terminalSpawn.rethrow)
      if (earlyTab?.closedByUser()) {
        // Close a terminal created after its tab was closed before pasting; command-line prompts may already have reached it.
        await context.runtime.closeTerminal(terminal.handle).catch(() => {})
        throw new AgentLaunchTabClosedError()
      }
      return {
        handle: terminal.handle,
        terminalCreation: terminal,
        // Keep the runtime-minted paneKey so the caller can identify the tab already created.
        ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {}),
        // A caller that shows the tab itself reports a failed reveal; the fallback it can't know.
        ...launchWarning(
          terminal.startupCwdFallback ? STARTUP_CWD_FALLBACK_SENTENCE : undefined,
          callerPresentsSurface ? undefined : terminal.warning
        ),
        ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {})
      }
    },
    deliverTerminalPrompt: async ({
      handle,
      agent,
      freshLaunch,
      terminalCreation,
      prompt,
      signal
    }) => {
      const { runtime } = context
      assertActive?.()
      const launchStarting = freshLaunch || runtime.isTerminalLaunchStarting(handle, agent)
      // A stdin-after-start prompt cannot ride a Windows launch line, so it needs the startup path's Windows proof (#10336).
      if (launchStarting && typeof runtime.deliverStartupFollowup === 'function') {
        return runtime.deliverStartupFollowup(
          handle,
          { agent, prompt: prompt.text },
          {
            agentLaunch: true,
            terminalCreation,
            ...(assertActive ? { assertBeforePromptWrite: assertActive } : {}),
            ...(signal ? { signal } : {})
          }
        )
      }
      return deliverTerminalAgentLaunchPrompt({
        runtime,
        handle,
        agent,
        freshLaunch,
        terminalCreation,
        text: prompt.text,
        ...(assertActive ? { assertBeforePromptWrite: assertActive } : {}),
        ...(signal ? { signal } : {})
      })
    }
  }
}

function launchWarning(...parts: (string | undefined)[]): { warning?: string } {
  const warning = parts.filter(Boolean).join(' ')
  return warning ? { warning } : {}
}
