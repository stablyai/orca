import { decideAgentLaunchIntentMode } from '../../../../agent-launch/agent-launch-intent-mode'
/** Resolve selectors and validate terminal reuse without creating a surface. */

import type {
  AgentLaunchIntent,
  AgentLaunchTarget,
  AgentLaunchModeReceipt
} from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { assertTerminalLaunchAdmissible } from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { resolveAgentLaunchModeOnHost } from '../../../../agent-launch/agent-launch-mode'
import { assertTuiAgentLaunchEnabled } from '../../../../agent-launch/disabled-agent-launch-refusal'
import {
  isAntigravityDiscoveredOnlyEffort,
  isAntigravityEffortLevel
} from '../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import {
  resolveAntigravityLaunchAcceptedEfforts,
  type AntigravityLaunchTarget
} from '../../../agent-session/model-catalog/antigravity-launch-effort'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'

import type { EarlyAgentLaunchTab } from './agent-launch-tab-publication'

type ResolvedAgentLaunchIntent = Omit<AgentLaunchIntent, 'sessionOptions'> & {
  sessionOptions?: Readonly<NonNullable<AgentLaunchParams['sessionOptions']>>
}

function normalizeLaunchSessionOptions(
  sessionOptions: AgentLaunchParams['sessionOptions']
): Readonly<NonNullable<AgentLaunchParams['sessionOptions']>> | undefined {
  if (!sessionOptions) {
    return undefined
  }
  const model = sessionOptions.model?.trim()
  const effort = sessionOptions.effort?.trim()
  const modelChanged = Boolean(model) && model !== sessionOptions.model
  const effortChanged = Boolean(effort) && effort !== sessionOptions.effort
  if (!modelChanged && !effortChanged) {
    return sessionOptions
  }
  return {
    ...sessionOptions,
    ...(modelChanged ? { model } : {}),
    ...(effortChanged ? { effort } : {})
  }
}

/** Resolve the selector once to avoid id:id: prefixes below the executor.
 * Use launch scope: floating workspaces have no Git worktree record, and folder rows are synthetic. */
async function resolveAgentLaunchTarget(
  params: AgentLaunchParams,
  runtime: Pick<OrcaRuntimeService, 'showTerminalWorkspaceLaunchScope'>
): Promise<{ target: AgentLaunchTarget; antigravityTarget: AntigravityLaunchTarget }> {
  if (params.target.kind === 'existing') {
    const workspace = await runtime.showTerminalWorkspaceLaunchScope(params.target.worktree)
    return {
      target: {
        kind: 'existing',
        worktree: workspace.id,
        workspacePath: workspace.path,
        connectionId: workspace.connectionId
      },
      antigravityTarget: { kind: 'workspace', scope: workspace }
    }
  }
  if (params.target.kind === 'create-worktree') {
    return {
      target: { kind: params.target.kind, create: { ...params.target.create } },
      antigravityTarget: {
        kind: 'repo',
        selector: worktreeCreateRepoSelector(params.target.create)
      }
    }
  }
  return {
    target: { kind: params.target.kind, create: { ...params.target.create } },
    antigravityTarget: {
      kind: 'folder-create',
      projectGroupId: params.target.create.projectGroupId,
      folderPath: params.target.create.folderPath,
      connectionId: params.target.create.connectionId
    }
  }
}

function assertValidAntigravityEffortSpelling(params: AgentLaunchParams): void {
  if (params.reuseTerminal || params.agent !== 'antigravity') {
    return
  }
  const model = params.sessionOptions?.model?.trim()
  const effort = params.sessionOptions?.effort?.trim()
  if (model && effort && !isAntigravityEffortLevel(effort)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Agent antigravity model ${model} does not support effort ${effort}.`
    )
  }
}

async function resolveAgentLaunchAntigravityEfforts(
  params: AgentLaunchParams,
  runtime: OrcaRuntimeService,
  antigravityTarget: AntigravityLaunchTarget
): Promise<readonly string[] | undefined> {
  if (params.reuseTerminal || params.agent !== 'antigravity') {
    return undefined
  }
  const model = params.sessionOptions?.model?.trim()
  const effort = params.sessionOptions?.effort?.trim()
  if (!model || !isAntigravityDiscoveredOnlyEffort(effort)) {
    return undefined
  }
  const checked = await resolveAntigravityLaunchAcceptedEfforts({
    runtime,
    agent: params.agent,
    model,
    effort,
    target: antigravityTarget
  })
  if (checked.kind === 'refused') {
    throw new OrchestrationError('invalid_argument', checked.message)
  }
  return checked.kind === 'accepted' ? checked.acceptedEfforts : undefined
}

function agentLaunchIntent(
  params: AgentLaunchParams,
  target: AgentLaunchTarget,
  /** The pane of a tab already shown for this launch; the spawn must land in it. */
  publishedPaneKey: string | undefined,
  acceptedEfforts?: readonly string[]
): ResolvedAgentLaunchIntent {
  const paneKey = publishedPaneKey ?? params.paneKey
  const sessionOptions = normalizeLaunchSessionOptions(params.sessionOptions)
  return {
    agent: params.agent,
    target,
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(sessionOptions ? { sessionOptions } : {}),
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
    ...(acceptedEfforts ? { acceptedEfforts } : {})
  }
}

async function validateReusedTerminal(
  intent: AgentLaunchIntent,
  runtime: Pick<
    OrcaRuntimeService,
    'showTerminal' | 'isTerminalRunningAgent' | 'isTerminalLaunchStarting'
  >
): Promise<void> {
  if (!intent.reuseTerminal) {
    return
  }
  if (intent.target.kind !== 'existing') {
    throw new Error('agent_launch_reuse_requires_existing_workspace')
  }
  const terminal = await runtime.showTerminal(intent.reuseTerminal.handle)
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
  assertValidAntigravityEffortSpelling(params)
  const { target, antigravityTarget } = await resolveAgentLaunchTarget(params, runtime)
  const acceptedEfforts = await resolveAgentLaunchAntigravityEfforts(
    params,
    runtime,
    antigravityTarget
  )
  const intent = agentLaunchIntent(params, target, early?.paneKey, acceptedEfforts)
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
