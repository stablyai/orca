// Layout-owner build: a window tab's agent launch and startup draft, run by main as its pane would.
import { assertTerminalStartAllowed } from './terminal-start-ownership'
import {
  beginPaneAgentLaunch,
  endPaneAgentLaunch,
  type PaneAgentLaunch
} from '../../../agent-launch/pane-agent-launch-lifecycle'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import {
  readTerminalStartFailure,
  terminalStartError
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { AgentLaunchTabClosedError } from '../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import { agentLaunchFailureCode } from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { Store } from '../../../persistence/loading-store/store'
import type { TerminalCreateOptions } from './terminal-create-options'
import type {
  CommandOf,
  LayoutApplyReply
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { readLaunchSessionOptions } from '../../../../shared/agent-launch/startup/launch-session-options'
import type {
  WindowTabCreateRefusal,
  WindowTabCreateReply
} from '../../../../shared/rpc-contract/terminal/window-tab-start-params'

export type WindowTabStartInputs = {
  /** The pane's own `agent.launch` request, as its pty:spawn carries it. */
  agentLaunch?: unknown
  /** A draft its agent takes only after start: pasted once the agent is ready. */
  draftPaste?: { agent: TuiAgent; content: string }
  /** View facts only, for the view that attaches: never a start input. */
  initialAgentStatus?: { agent: TuiAgent; prompt: string }
  /** The tab as the window drew it, written inside the start (one call: no unstarted gap). */
  tabCreate?: CommandOf<'createTerminalTab'>
}

/** Main refused the window's tab: nothing was written or started. */
export class WindowTabCreateRefusedError extends Error {
  constructor(readonly code: WindowTabCreateRefusal) {
    super(code)
  }
}

/** Writes the window's drawn tab as the start's first step; another start of the pane already waits on this one. */
export async function writeWindowTab(
  apply: (
    command: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }
  ) => Promise<LayoutApplyReply>,
  pane: { worktreeId: string; tabId: string; leafId: string },
  tabCreate: CommandOf<'createTerminalTab'> | undefined
): Promise<void> {
  if (!tabCreate) {
    return
  }
  if (
    tabCreate.workspace !== pane.worktreeId ||
    tabCreate.tabId !== pane.tabId ||
    tabCreate.leafId !== pane.leafId
  ) {
    throw new WindowTabCreateRefusedError('invalid_params')
  }
  const reply = await apply({ ...tabCreate, tabId: pane.tabId, leafId: pane.leafId })
  if (!reply.ok) {
    // `host_not_owned` stays thrown: a paired server may hold it, so the window starts it, as today.
    throw reply.code === 'host_not_owned'
      ? new Error('host_not_owned')
      : new WindowTabCreateRefusedError(reply.code)
  }
}

/** The one-call create's answer: a refusal or a failed start is an answer, so it keeps its frame. */
export async function windowTabCreateReply(
  start: Promise<RuntimeTerminalCreate>
): Promise<WindowTabCreateReply> {
  try {
    return { terminal: await start }
  } catch (error) {
    if (error instanceof WindowTabCreateRefusedError) {
      return { refused: error.code }
    }
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'host_not_owned') {
      throw error
    }
    return { startFailure: message }
  }
}

type StartInputParams = {
  telemetry?: TerminalCreateOptions['telemetry']
  agentLaunch?: unknown
  command?: string
  launchSessionOptions?: unknown
  startupAgent?: TuiAgent
  agentArgs?: string | null
  launchPreferences?: TerminalCreateOptions['launchPreferences']
  startupPrompt?: string
  startupPromptDelivery?: 'auto-submit' | 'draft'
  draftPaste?: { agent: TuiAgent; content: string }
  initialAgentStatus?: { agent: TuiAgent; prompt: string }
  windowTabCreate?: CommandOf<'createTerminalTab'>
}

function windowCommandSessionOptions(
  params: StartInputParams
): Pick<TerminalCreateOptions, 'appliedSessionOptions'> {
  // Only a command the window built applies them; a planned launch names its own.
  const values =
    params.command && params.agentLaunch === undefined
      ? readLaunchSessionOptions(params.launchSessionOptions)
      : undefined
  return values ? { appliedSessionOptions: values } : {}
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
  | 'appliedSessionOptions'
> &
  WindowTabStartInputs {
  return {
    ...(params.telemetry ? { telemetry: params.telemetry } : {}),
    ...(params.agentLaunch !== undefined ? { agentLaunch: params.agentLaunch } : {}),
    ...windowCommandSessionOptions(params),
    ...(params.startupAgent ? { startupAgent: params.startupAgent } : {}),
    ...(params.agentArgs !== undefined ? { agentArgs: params.agentArgs } : {}),
    ...(params.launchPreferences ? { launchPreferences: params.launchPreferences } : {}),
    ...(params.startupPrompt !== undefined ? { startupPrompt: params.startupPrompt } : {}),
    // As createAgentSession plans it: the prompt rides the launch line at any size.
    ...(params.startupPromptDelivery
      ? { startupPromptDelivery: params.startupPromptDelivery, startupPromptCarry: 'force-line' }
      : {}),
    ...(params.draftPaste ? { draftPaste: params.draftPaste } : {}),
    ...(params.initialAgentStatus ? { initialAgentStatus: params.initialAgentStatus } : {}),
    ...(params.windowTabCreate ? { tabCreate: params.windowTabCreate } : {})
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
  /** Main will not paste this draft, and the window armed no paste of its own. */
  draftNotPasted: (draft: { agent: TuiAgent }) => void
}

export async function startWindowTabWithInputs(
  host: WindowTabStartHost,
  pane: { worktreeId: string; tabId: string; leafId: string },
  {
    agentLaunch,
    draftPaste,
    initialAgentStatus: _viewFacts,
    tabCreate: _writtenFirst,
    ...opts
  }: WindowTabCreateOptions & WindowTabStartInputs,
  create: Create
): Promise<RuntimeTerminalCreate> {
  if (opts.startupAgent && opts.resumeProviderSession) {
    // As the window's own model start refuses it: a model launch cannot resume a session.
    return create({ ...opts, startFailure: new Error('capability_unsupported') })
  }
  let terminal: RuntimeTerminalCreate
  try {
    if (opts.command && agentLaunch === undefined) {
      try {
        await assertTerminalStartAllowed(host.runtime, opts.command)
      } catch (error) {
        return await create({ ...opts, startFailure: toError(error) })
      }
    }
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
    appliedSessionOptions: _applied,
    startupCommandDelivery: _delivery,
    telemetry: _telemetry,
    env,
    ...paneOpts
  } = opts
  let launch: PaneAgentLaunch | null = null
  let failed: LaunchFailure | undefined
  // Ends the launch once, at the first failure seen, so the pane shows one typed outcome.
  const failure = (error: unknown): LaunchFailure =>
    (failed ??= launch ? endFailedLaunch(launch, error) : refusedUntracked(host, pane, error))
  let planned: WindowTabCreateOptions
  try {
    const began = await beginPaneAgentLaunch({
      runtime: host.runtime,
      store: host.store ?? undefined,
      worktreeId: pane.worktreeId,
      paneKey: makePaneKey(pane.tabId, pane.leafId),
      request: launchRequest,
      onTracked: (tracked) => {
        launch = tracked
      }
    })
    // It starts in the pane's own workspace, never one its request names instead.
    if (began.worktree !== pane.worktreeId) {
      throw new Error('agent_launch_request_invalid')
    }
    const plan = await host.runtime.planAgentPaneLaunch(
      pane.worktreeId,
      { ...paneOpts, ...began.options, cwd: began.options.cwd ?? paneOpts.cwd },
      began.sessionOptions
    )
    began.launch.launchRuntime = plan.launchRuntime
    const { startupAgent: _startupAgent, ...planOpts } = plan
    // The pane's env stays under the plan's, as in its own spawn.
    planned = {
      ...planOpts,
      ...(env || plan.env ? { env: { ...env, ...plan.env } } : {}),
      onBeforeProviderSpawn: () => {
        // As the pane's own spawn: a pane the user closed meanwhile starts nothing, and only past
        // this point can a failure no longer prove nothing ran.
        began.launch.refuseIfClosed()
        began.launch.dispatched = true
      }
    }
  } catch (error) {
    // The pane stays with the launch's typed refusal, so the window shows its launch notice.
    planned = { ...paneOpts, startFailure: toError(error) }
  }
  try {
    const terminal = await create({
      ...planned,
      startFailureShown: (error) => failure(error).shown
    })
    endPaneAgentLaunch(launch, { started: true })
    return terminal
  } catch (error) {
    throw failure(error).thrown
  }
}

/** What a failed launch throws, and what its pane shows: null for a pane the user closed. */
type LaunchFailure = { thrown: unknown; shown: unknown }

function endFailedLaunch(launch: PaneAgentLaunch, error: unknown): LaunchFailure {
  const closed = launch.running.closedByUser() || error instanceof AgentLaunchTabClosedError
  if (toError(error).message === 'agent_session_exited_during_start') {
    const startFailure = readTerminalStartFailure(error)
    endPaneAgentLaunch(launch, {
      exitedDuringStart: true,
      ...(startFailure ? { terminalStartFailure: startFailure } : {})
    })
    // As the pane's own spawn: the window hears the launch's refusal, not the raw exit.
    const thrown = launch.returnLaunchFailure
      ? error
      : terminalStartError(
          AGENT_LAUNCH_PANE_REFUSED_CODE,
          startFailure?.cause,
          startFailure?.incarnationId
        )
    return { thrown, shown: thrown }
  }
  const thrown = endPaneAgentLaunch(launch, { error }) ?? error
  return { thrown, shown: closed ? null : thrown }
}

// Refused before it was tracked: the window still hears, as the pane's own spawn tells it.
function refusedUntracked(
  host: WindowTabStartHost,
  pane: { worktreeId: string; tabId: string; leafId: string },
  error: unknown
): LaunchFailure {
  host.runtime.reportAgentLaunchPaneVerdict(pane, {
    kind: 'not-started',
    code: agentLaunchFailureCode(error)
  })
  const thrown = new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
  return { thrown, shown: thrown }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
