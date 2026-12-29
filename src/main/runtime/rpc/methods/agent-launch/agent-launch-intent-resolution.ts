import { decideAgentLaunchIntentMode } from '../../../../agent-launch/agent-launch-intent-mode'
/** Resolve selectors and validate terminal reuse without creating a surface. */

import type {
  AgentLaunchIntent,
  AgentLaunchTarget,
  AgentLaunchModeReceipt
} from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  AUTO_COMPACT_WINDOW_OPTION_ID,
  DEFAULT_AUTO_COMPACT_WINDOW
} from '#shared/agent-session/options/auto-compact-window'
import { checkLaunchAutoCompactWindow } from '#shared/agent-session/options/launch/auto-compact-window-launch'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { WorkspaceLookupsPart } from '../../../workspaces/catalog/workspace-lookups-part'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import { assertTerminalLaunchAdmissible } from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { resolveAgentLaunchModeOnHost } from '../../../../agent-launch/agent-launch-mode'
import { assertTuiAgentLaunchEnabled } from '../../../../agent-launch/disabled-agent-launch-refusal'

import type { EarlyAgentLaunchTab } from './agent-launch-tab-publication'

type ResolvedAgentLaunchIntent = Omit<AgentLaunchIntent, 'sessionOptions'> & {
  sessionOptions?: Readonly<NonNullable<AgentLaunchParams['sessionOptions']>>
}

/** Resolve the selector once to avoid id:id: prefixes below the executor.
 * Use launch scope: floating workspaces have no Git worktree record, and folder rows are synthetic. */
async function agentLaunchTarget(
  params: AgentLaunchParams,
  catalog: Pick<WorkspaceLookupsPart, 'showTerminalWorkspaceLaunchScope'>
): Promise<AgentLaunchTarget> {
  if (params.target.kind !== 'existing') {
    return { kind: params.target.kind, create: { ...params.target.create } }
  }
  const workspace = await catalog.showTerminalWorkspaceLaunchScope(params.target.worktree)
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
    target: await agentLaunchTarget(params, runtime.parts.catalog),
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
    ...(params.surface ? { surface: params.surface } : {})
  }
}

async function validateReusedTerminal(
  intent: AgentLaunchIntent,
  runtime: {
    parts: {
      records: Pick<TerminalRecordsPart, 'isTerminalLaunchStarting'>
      agents: Pick<PaneAgentsPart, 'isTerminalRunningAgent'>
      queries: Pick<TerminalQueriesPart, 'showTerminal'>
    }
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
    !runtime.parts.records.isTerminalLaunchStarting(handle, intent.agent) &&
    !(await runtime.parts.agents.isTerminalRunningAgent(handle))
  ) {
    throw new Error('agent_launch_terminal_not_running_agent')
  }
}

/** The chat record and the terminal's command would each drop a value they cannot read. */
function assertLaunchAutoCompactWindow({
  agent,
  sessionOptions,
  reuseTerminal
}: AgentLaunchParams): void {
  const requested = sessionOptions?.[AUTO_COMPACT_WINDOW_OPTION_ID]
  if (requested === undefined || requested === DEFAULT_AUTO_COMPACT_WINDOW) {
    return
  }
  if (reuseTerminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--autocompact cannot be applied when reusing an existing terminal.'
    )
  }
  const checked = checkLaunchAutoCompactWindow(agent, requested)
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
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
      runtime.parts.host.requireStore().getSettings().disabledTuiAgents
    )
  }
  assertLaunchAutoCompactWindow(params)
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
      : preflight
  assertTerminalLaunchAdmissible(intent, decidedMode.mode)
  return { intent, decidedMode }
}
