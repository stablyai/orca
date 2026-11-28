// Layout-owner build: a window tab's agent launch and startup draft, run by main as its pane would.
import {
  beginPaneAgentLaunch,
  endPaneAgentLaunch,
  type PaneAgentLaunch
} from '../../../agent-launch/pane-agent-launch-lifecycle'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { readTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { agentLaunchFailureCode } from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { Store } from '../../../persistence/loading-store/store'
import type { TerminalCreateOptions } from './terminal-create-options'

export type WindowTabStartInputs = {
  /** The pane's own `agent.launch` request, as its pty:spawn carries it. */
  agentLaunch?: unknown
  /** A draft its agent takes only after start: pasted once the agent is ready. */
  draftPaste?: { agent: TuiAgent; content: string }
}

type StartInputParams = {
  telemetry?: TerminalCreateOptions['telemetry']
  agentLaunch?: unknown
  startupAgent?: TuiAgent
  agentArgs?: string | null
  launchPreferences?: TerminalCreateOptions['launchPreferences']
  startupPrompt?: string
  startupPromptDelivery?: 'auto-submit' | 'draft'
  draftPaste?: { agent: TuiAgent; content: string }
}

/** The window tab's start inputs from its `terminal.create` params, as main's create reads them. */
export function windowTabStartOptions(
  params: StartInputParams
): Pick<
  TerminalCreateOptions,
  | 'telemetry'
  | 'startupAgent'
  | 'agentArgs'
  | 'launchPreferences'
  | 'startupPrompt'
  | 'startupPromptDelivery'
  | 'startupPromptCarry'
> &
  WindowTabStartInputs {
  return {
    ...(params.telemetry ? { telemetry: params.telemetry } : {}),
    ...(params.agentLaunch !== undefined ? { agentLaunch: params.agentLaunch } : {}),
    ...(params.startupAgent ? { startupAgent: params.startupAgent } : {}),
    ...(params.agentArgs !== undefined ? { agentArgs: params.agentArgs } : {}),
    ...(params.launchPreferences ? { launchPreferences: params.launchPreferences } : {}),
    ...(params.startupPrompt !== undefined ? { startupPrompt: params.startupPrompt } : {}),
    // As createAgentSession plans it: the prompt rides the launch line at any size.
    ...(params.startupPromptDelivery
      ? { startupPromptDelivery: params.startupPromptDelivery, startupPromptCarry: 'force-line' }
      : {}),
    ...(params.draftPaste ? { draftPaste: params.draftPaste } : {})
  }
}

export type WindowTabCreateOptions = Omit<
  TerminalCreateOptions,
  'tabId' | 'leafId' | 'presentation'
>
type Create = (opts: WindowTabCreateOptions) => Promise<RuntimeTerminalCreate>

export type WindowTabStartHost = {
  runtime: OrcaRuntimeService
  store: { getWorkspaceSession?: Store['getWorkspaceSession'] } | null | undefined
  pasteDraft: (handle: string, draft: { agent: TuiAgent; content: string }) => void
  /** Replaces the failure the pane shows with the launch's typed refusal. */
  showPaneStartFailure: (error: Error) => void
  /** Main will not paste this draft, and the window armed no paste of its own. */
  draftNotPasted: (draft: { agent: TuiAgent }) => void
}

export async function startWindowTabWithInputs(
  host: WindowTabStartHost,
  pane: { worktreeId: string; tabId: string; leafId: string },
  { agentLaunch, draftPaste, ...opts }: WindowTabCreateOptions & WindowTabStartInputs,
  create: Create
): Promise<RuntimeTerminalCreate> {
  if (opts.startupAgent && opts.resumeProviderSession) {
    // As the window's own model start refuses it: a model launch cannot resume a session.
    return create({ ...opts, startFailure: new Error('capability_unsupported') })
  }
  let terminal: RuntimeTerminalCreate
  try {
    terminal =
      agentLaunch === undefined
        ? await create(opts)
        : await startPaneAgentLaunch(host, pane, agentLaunch, opts, create)
  } catch (error) {
    if (draftPaste) {
      host.draftNotPasted(draftPaste)
    }
    throw error
  }
  if (draftPaste) {
    // An attach finds a terminal this start never ran, so nothing pastes the draft into it.
    if (terminal.isReattach) {
      host.draftNotPasted(draftPaste)
    } else {
      host.pasteDraft(terminal.handle, draftPaste)
    }
  }
  return terminal
}

async function startPaneAgentLaunch(
  host: WindowTabStartHost,
  pane: { worktreeId: string; tabId: string; leafId: string },
  launchRequest: unknown,
  opts: WindowTabCreateOptions,
  create: Create
): Promise<RuntimeTerminalCreate> {
  // The planned launch replaces whatever the pane would have run, as in its own spawn.
  const {
    command: _command,
    launchConfig: _config,
    launchAgent: _agent,
    startupCommandDelivery: _delivery,
    telemetry: _telemetry,
    env,
    ...paneOpts
  } = opts
  const began: { launch: PaneAgentLaunch | null } = { launch: null }
  let planned: WindowTabCreateOptions
  try {
    const { launch, worktree, options, sessionOptions } = await beginPaneAgentLaunch({
      runtime: host.runtime,
      store: host.store ?? undefined,
      worktreeId: pane.worktreeId,
      paneKey: makePaneKey(pane.tabId, pane.leafId),
      request: launchRequest,
      onTracked: (tracked) => {
        began.launch = tracked
      }
    })
    // It starts in the pane's own workspace, never one its request names instead.
    if (worktree !== pane.worktreeId) {
      throw new Error('agent_launch_request_invalid')
    }
    const plan = await host.runtime.planAgentPaneLaunch(
      pane.worktreeId,
      { ...paneOpts, ...options, cwd: options.cwd ?? paneOpts.cwd },
      sessionOptions
    )
    launch.launchRuntime = plan.launchRuntime
    const { startupAgent: _startupAgent, ...planOpts } = plan
    // The pane's env stays under the plan's, as in its own spawn.
    planned = { ...planOpts, ...(env || plan.env ? { env: { ...env, ...plan.env } } : {}) }
  } catch (error) {
    let refused: Error | null
    if (began.launch) {
      refused = endPaneAgentLaunch(began.launch, { error })
    } else {
      // Refused before it was tracked: the window still hears, as the pane's own spawn tells it.
      host.runtime.reportAgentLaunchPaneVerdict(
        { worktreeId: pane.worktreeId, tabId: pane.tabId, leafId: pane.leafId },
        { kind: 'not-started', code: agentLaunchFailureCode(error) }
      )
      refused = new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
    }
    // The pane stays with the launch's typed refusal, so the window shows its launch notice.
    return create({ ...paneOpts, startFailure: refused ?? toError(error) })
  }
  const launch = began.launch
  try {
    const terminal = await create({
      ...planned,
      onBeforeProviderSpawn: () => {
        // As the pane's own spawn: a pane the user closed meanwhile starts nothing, and only past
        // this point can a failure no longer prove nothing ran.
        launch?.refuseIfClosed()
        if (launch) {
          launch.dispatched = true
        }
      }
    })
    endPaneAgentLaunch(launch, { started: true })
    return terminal
  } catch (error) {
    const startFailure = readTerminalStartFailure(error)
    const refused = endPaneAgentLaunch(
      launch,
      toError(error).message === 'agent_session_exited_during_start'
        ? {
            exitedDuringStart: true,
            ...(startFailure ? { terminalStartFailure: startFailure } : {})
          }
        : { error }
    )
    if (refused) {
      // The window shows the launch's own notice for a refused launch, as for its own spawn.
      host.showPaneStartFailure(refused)
    }
    throw refused ?? error
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
