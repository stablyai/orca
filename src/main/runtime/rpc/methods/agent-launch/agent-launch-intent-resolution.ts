import { decideAgentLaunchIntentMode } from '../../../../agent-launch/agent-launch-intent-mode'
/** Resolve selectors and validate terminal reuse without creating a surface. */

import { checkAgentLaunchModelPreferences } from '../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import type {
  AgentLaunchIntent,
  AgentLaunchMode,
  AgentLaunchTarget,
  AgentLaunchModeReceipt
} from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { isAntigravityEffortLevel } from '../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { assertTerminalLaunchAdmissible } from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { resolveAgentLaunchModeOnHost } from '../../../../agent-launch/agent-launch-mode'
import { assertTuiAgentLaunchEnabled } from '../../../../agent-launch/disabled-agent-launch-refusal'
import {
  readAntigravityLaunchListedEfforts,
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
  const rawModel = sessionOptions.model
  const rawEffort = sessionOptions.effort
  const model = rawModel?.trim()
  const effort = rawEffort?.trim()
  if (model === rawModel && effort === rawEffort) {
    return sessionOptions
  }
  const next = { ...sessionOptions }
  if (rawModel !== undefined) {
    if (model) {
      next.model = model
    } else {
      delete next.model
    }
  }
  if (rawEffort !== undefined) {
    if (effort) {
      next.effort = effort
    } else {
      delete next.effort
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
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

async function resolveAgentLaunchListedEfforts(
  params: AgentLaunchParams,
  sessionOptions: ResolvedAgentLaunchIntent['sessionOptions'],
  mode: AgentLaunchMode,
  runtime: OrcaRuntimeService,
  antigravityTarget: AntigravityLaunchTarget
): Promise<readonly string[] | undefined> {
  if (params.reuseTerminal || params.agent !== 'antigravity') {
    return undefined
  }
  const explicitModel = sessionOptions?.model
  const explicitEffort = sessionOptions?.effort
  if (explicitModel && explicitEffort) {
    const knownLevel = isAntigravityEffortLevel(explicitEffort)
    const listedEfforts = knownLevel
      ? await readAntigravityLaunchListedEfforts(
          runtime,
          antigravityTarget,
          explicitModel,
          explicitEffort,
          params.cwd
        )
      : undefined
    // Structured chats can run under non-personal Chat auth or Windows WSL where terminal listings are skipped.
    if (mode === 'terminal' || !knownLevel || listedEfforts !== undefined) {
      const checked = checkAgentLaunchModelPreferences({
        agent: params.agent,
        model: explicitModel,
        effort: explicitEffort,
        listedEfforts
      })
      if ('refusal' in checked) {
        throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
      }
    }
    return listedEfforts
  }
  if (!sessionOptions && mode === 'terminal') {
    const chatModel = params.chatOptions?.model?.trim()
    const chatEffort = params.chatOptions?.effort?.trim()
    if (chatModel && chatEffort && isAntigravityEffortLevel(chatEffort)) {
      return readAntigravityLaunchListedEfforts(
        runtime,
        antigravityTarget,
        chatModel,
        chatEffort,
        params.cwd
      )
    }
  }
  return undefined
}

function agentLaunchIntent(
  params: AgentLaunchParams,
  target: AgentLaunchTarget,
  sessionOptions: ResolvedAgentLaunchIntent['sessionOptions'],
  /** The pane of a tab already shown for this launch; the spawn must land in it. */
  publishedPaneKey: string | undefined
): ResolvedAgentLaunchIntent {
  const paneKey = publishedPaneKey ?? params.paneKey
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
    ...(params.surface ? { surface: params.surface } : {})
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
  const sessionOptions = normalizeLaunchSessionOptions(params.sessionOptions)
  const { target, antigravityTarget } = await resolveAgentLaunchTarget(params, runtime)
  const baseIntent = agentLaunchIntent(params, target, sessionOptions, early?.paneKey)
  await validateReusedTerminal(baseIntent, runtime)
  const preflight = decideAgentLaunchIntentMode({ intent: baseIntent, runtime, ...modeOptions })
  const decidedMode =
    baseIntent.target.kind === 'existing'
      ? await resolveAgentLaunchModeOnHost(
          runtime,
          preflight,
          { worktreeId: baseIntent.target.worktree },
          baseIntent.agent,
          undefined,
          {
            phase: 'before-effects',
            agent: baseIntent.agent,
            workspacePath: baseIntent.target.workspacePath,
            cwd: baseIntent.cwd
          }
        )
      : preflight
  const listedEfforts = await resolveAgentLaunchListedEfforts(
    params,
    sessionOptions,
    decidedMode.mode,
    runtime,
    antigravityTarget
  )
  const intent = listedEfforts ? { ...baseIntent, listedEfforts } : baseIntent
  assertTerminalLaunchAdmissible(intent, decidedMode.mode)
  return { intent, decidedMode }
}
