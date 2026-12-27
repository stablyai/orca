import { decideAgentLaunchIntentMode } from '../../../../agent-launch/agent-launch-intent-mode'
/** Resolve selectors and validate terminal reuse without creating a surface. */

import type {
  AgentLaunchIntent,
  AgentLaunchTarget,
  AgentLaunchModeReceipt
} from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import { assertTerminalLaunchAdmissible } from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { requestsCwdOutsideWorkspaceRoot } from '#shared/shell/launch/terminal-startup-cwd'
import { resolveAgentLaunchModeOnHost } from '../../../../agent-launch/agent-launch-mode'
import { assertTuiAgentLaunchEnabled } from '../../../../agent-launch/disabled-agent-launch-refusal'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'
import { assertClaudeLaunchAccountUsable } from '../../../../agent-launch/agent-launch-claude-account'

import type { EarlyAgentLaunchTab } from './agent-launch-tab-publication'

type ResolvedAgentLaunchIntent = Omit<AgentLaunchIntent, 'sessionOptions'> & {
  sessionOptions?: Readonly<NonNullable<AgentLaunchParams['sessionOptions']>>
}

/** Resolve the selector once to avoid id:id: prefixes below the executor.
 * Use launch scope: floating workspaces have no Git worktree record, and folder rows are synthetic. */
async function agentLaunchTarget(
  params: AgentLaunchParams,
  runtime: Pick<OrcaRuntimeService, 'showTerminalWorkspaceLaunchScope'>
): Promise<AgentLaunchTarget> {
  if (params.target.kind !== 'existing') {
    return { kind: params.target.kind, create: { ...params.target.create } }
  }
  const workspace = await runtime.showTerminalWorkspaceLaunchScope(params.target.worktree)
  return {
    kind: 'existing',
    worktree: workspace.id,
    workspacePath: workspace.path,
    connectionId: workspace.connectionId
  }
}

async function agentLaunchIntent(
  params: AgentLaunchParams,
  runtime: OrcaRuntimeService,
  /** The pane of a tab already shown for this launch; the spawn must land in it. */
  publishedPaneKey: string | undefined
): Promise<ResolvedAgentLaunchIntent> {
  const paneKey = publishedPaneKey ?? params.paneKey
  return {
    agent: params.agent,
    target: await agentLaunchTarget(params, runtime),
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(params.sessionOptions ? { sessionOptions: params.sessionOptions } : {}),
    ...(params.chatOptions ? { chatOptions: params.chatOptions } : {}),
    ...(params.reuseTerminal ? { reuseTerminal: params.reuseTerminal } : {}),
    // `null` means "no arguments" and must survive; only absence falls back to the settings default.
    ...(params.agentArgs !== undefined ? { agentArgs: params.agentArgs } : {}),
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.launchSource ? { launchSource: params.launchSource } : {}),
    ...(paneKey ? { paneKey } : {}),
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.accountEnv ? { accountEnv: params.accountEnv } : {}),
    ...(params.nativeChatDefault !== undefined
      ? { nativeChatDefault: params.nativeChatDefault }
      : {}),
    ...(params.surface ? { surface: params.surface } : {}),
    ...(params.claudeAccountId ? { claudeAccountId: params.claudeAccountId } : {})
  }
}

async function validateReusedTerminal(
  intent: AgentLaunchIntent,
  runtime: Pick<OrcaRuntimeService, 'isTerminalRunningAgent' | 'isTerminalLaunchStarting'> & {
    parts: { queries: Pick<TerminalQueriesPart, 'showTerminal'> }
  }
): Promise<void> {
  if (!intent.reuseTerminal) {
    return
  }
  if (intent.target.kind !== 'existing') {
    throw new Error('agent_launch_reuse_requires_existing_workspace')
  }
  const terminal = await runtime.parts.queries.showTerminal(intent.reuseTerminal.handle)
  if (terminal.worktreeId !== intent.target.worktree) {
    throw new Error('agent_launch_terminal_worktree_mismatch')
  }
  const { handle } = intent.reuseTerminal
  if (
    !runtime.isTerminalLaunchStarting(handle, intent.agent) &&
    !(await runtime.isTerminalRunningAgent(handle))
  ) {
    throw new Error('agent_launch_terminal_not_running_agent')
  }
}

/** Stands in for a worktree not created yet: `.` is its root wherever it lands. */
const UNCREATED_WORKTREE_PATH = '/uncreated-worktree'

/** `--account` never runs in a terminal, so a repo whose host can't start chats says so before the
 *  worktree exists. An unreadable repo keeps the preflight: the create reports what is wrong with it. */
async function modeBeforeAccountWorktree(
  { target }: Pick<AgentLaunchParams, 'target'>,
  { agent, claudeAccountId, cwd }: Pick<AgentLaunchIntent, 'agent' | 'claudeAccountId' | 'cwd'>,
  runtime: OrcaRuntimeService,
  preflight: AgentLaunchModeReceipt
): Promise<AgentLaunchModeReceipt> {
  if (!claudeAccountId || target.kind !== 'create-worktree') {
    return preflight
  }
  const place = { repoSelector: worktreeCreateRepoSelector(target.create) }
  const mode = await resolveAgentLaunchModeOnHost(runtime, preflight, place, agent, undefined, {
    phase: 'before-effects',
    agent,
    ...(requestsCwdOutsideWorkspaceRoot(UNCREATED_WORKTREE_PATH, cwd) ? { cwd } : {})
  })
  return mode.reason === 'structured_support_unknown' ? preflight : mode
}

/** Resolve and validate before creation so a throw proves failed rather than unknown in the ledger. */
export async function resolveUnlaunchedIntent(
  params: AgentLaunchParams,
  runtime: OrcaRuntimeService,
  early: EarlyAgentLaunchTab | null,
  modeOptions: { terminalOnly?: boolean; callerRendersStructured?: boolean } = {}
): Promise<{ intent: ResolvedAgentLaunchIntent; decidedMode: AgentLaunchModeReceipt }> {
  // Before any workspace exists; a reused terminal already runs its agent, so only new launches refuse.
  if (!params.reuseTerminal) {
    assertTuiAgentLaunchEnabled(
      params.agent,
      runtime.requireStore().getSettings().disabledTuiAgents
    )
  }
  const intent = await agentLaunchIntent(params, runtime, early?.paneKey)
  await validateReusedTerminal(intent, runtime)
  const preflight = decideAgentLaunchIntentMode({ intent, runtime, ...modeOptions })
  const decidedMode =
    intent.target.kind === 'existing'
      ? await resolveAgentLaunchModeOnHost(
          runtime,
          preflight,
          { worktreeId: intent.target.worktree },
          intent.agent,
          undefined,
          {
            phase: 'before-effects',
            agent: intent.agent,
            workspacePath: intent.target.workspacePath,
            cwd: intent.cwd
          }
        )
      : await modeBeforeAccountWorktree(params, intent, runtime, preflight)
  assertTerminalLaunchAdmissible(intent, decidedMode.mode)
  if (intent.claudeAccountId) {
    assertClaudeLaunchAccountUsable(intent.claudeAccountId)
  }
  return { intent, decidedMode }
}
