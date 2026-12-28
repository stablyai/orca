import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeNativeChatDraftResolutions } from '../../agent-session/launch/runtime-native-chat-draft-resolutions'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { Late } from '../../parts/late'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../../terminal/output/headless-screens-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import type { StartupFollowupPromptOptions } from './runtime-worktree-startup-readiness'
import type { WorktreeStartupPlans } from './worktree-startup-plans'

/** Puts the first prompt or draft into a terminal that just started. */
export type StartupPrompts = {
  readonly nativeChatDraftResolutions: RuntimeNativeChatDraftResolutions
  readonly getNativeChatLaunchDraftResolutionClientEventSnapshot: () => Extract<
    RuntimeClientEvent,
    {
      type: 'nativeChatLaunchDraftResolved'
    }
  >[]
  readonly startupPlans: WorktreeStartupPlans

  launchComposerReady(ptyId: string): Promise<boolean> | undefined
  forgetLaunchComposer(ptyId: string): void
  pasteStartupDraftWhenReady(
    handle: string,
    draft: WorktreeStartupDraftPaste,
    onNotPasted?: () => void
  ): void
  /** Hold submits to a fresh launch of `agent` until its composer is up (launch-composer-watch.ts). */
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void
  deliverStartupFollowup(
    handle: string,
    followup: WorktreeStartupFollowup,
    options?: StartupFollowupPromptOptions
  ): Promise<boolean>
}

export type StartupPromptsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  events: RuntimeEvents
  ptyHost: PtyHost
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  input: TerminalInput
  tabs: SessionTabLists

  launches: Late<TerminalLaunches, 'resolveStartupAgentLaunchRuntime'>
}

/** What the runtime service offers its callers from here. */
export const STARTUP_PROMPTS_API = [
  'deliverStartupDraft',
  'deliverStartupFollowup',
  'getNativeChatLaunchDraftResolutionClientEventSnapshot',
  'resolveStartupDraftAgent',
  'waitForFreshWorkerComposer',
  'watchLaunchComposer'
] as const
