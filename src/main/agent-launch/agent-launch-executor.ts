import type { RuntimeTerminalCreate } from '../../shared/terminal/runtime/runtime-terminal-create-contract'
import { decideAgentLaunchIntentMode } from './agent-launch-intent-mode'
/** Structured launches create the workspace without an agent, then ask its host for chat support.
 * The host needs the created workspace to answer; a definitive refusal starts a terminal agent. */

import { assertAgentPromptRequestActive } from '../runtime/terminal/input/agent-prompt-signals'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import {
  type AgentLaunchResult,
  withoutReservedAgentCreateFields,
  type AgentLaunchModeReceipt
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import {
  combineLaunchWarnings,
  ignoredStructuredLaunchInputsWarning
} from './agent-launch-warnings'
import {
  launchPromptCreateInputs,
  deliverTerminalLaunchPrompt,
  HANDED_TO_TERMINAL,
  promptReceipt,
  settledAtCreation,
  settleLaunchPromptDisposal,
  terminalPromptCreateInputs
} from './agent-launch-prompt-delivery'
import { AgentLaunchSurfaceUnavailableError } from './agent-launch-surface-refusal'
import { structuredAgentSessionRefusalMessage } from '../native-chat/agent-session-wire/operations/structured-agent-session-refusal-message'
import { isDefinitiveAgentSessionCreateRefusal } from '../../shared/agent-session/failures/agent-session-definitive-refusal'
import {
  resolveAgentLaunchModeOnHost,
  type AgentLaunchModeSettlement,
  DEFAULT_LAUNCH_VOCABULARY,
  downgradeAgentLaunchModeForStructuredRefusal,
  warnStructuredLaunchDowngrade
} from './agent-launch-mode'

import {
  assertLegacyHostTarget,
  createLaunchPromptInputs,
  createdWorkspaceReport,
  legacyHostCreateResult
} from './agent-launch-legacy-host'
import {
  AgentLaunchStructuredSessionRefusedError,
  assertTerminalLaunchAdmissible,
  terminalLaunchInputs,
  type AgentLaunchStructuredSurface,
  type AgentLaunchWorkspaceFactory
} from './agent-launch-surface-factories'
import type { AgentLaunchExecution, AgentLaunchSurfaceExecution } from './agent-launch-execution'
import {
  beginCreatedWorkspaceLaunch,
  recoverCreatedWorkspace
} from './agent-launch-created-workspace'

import { opening, type AgentLaunchOpening } from './agent-launch-opening'

export type { AgentLaunchExecution } from './agent-launch-execution'

export async function executeAgentLaunch(
  execution: AgentLaunchExecution
): Promise<AgentLaunchResult> {
  const settled = await (await openAgentLaunch(execution)).settlement
  if (settled.status === 'rejected') {
    throw settled.reason
  }
  return settled.value
}

/** Resolve once the surface is published; prompt delivery continues in `settlement`. */
export async function openAgentLaunch(
  execution: AgentLaunchExecution
): Promise<AgentLaunchOpening> {
  const { intent, runtime } = execution
  const vocabulary = execution.vocabulary ?? DEFAULT_LAUNCH_VOCABULARY
  const preflight = execution.decidedMode ?? decideAgentLaunchIntentMode(execution)
  assertTerminalLaunchAdmissible(intent, preflight.mode)
  // A caller's own preparation (intent resolution) may have outlived its request.
  assertAgentPromptRequestActive(execution.signal)
  if (execution.promptPolicy === 'legacy-host') {
    assertLegacyHostTarget(execution)
    const placed = await resolveWorkspace(execution, preflight)
    const surface = published(execution, legacyHostCreateResult(execution, placed, preflight))
    return opening(surface, async () => surface)
  }

  // A reused process cannot accept new argv; deliver through its PTY.
  if (intent.reuseTerminal) {
    const reused = published(execution, {
      outcome: { kind: 'terminal', handle: intent.reuseTerminal.handle },
      worktreeId: intent.target.kind === 'existing' ? intent.target.worktree : '',
      receipt: preflight,
      ...promptReceipt(intent, settledAtCreation(intent, {}))
    })
    const { handle } = intent.reuseTerminal
    return opening(reused, async () => ({
      ...reused,
      ...promptReceipt(
        intent,
        await deliverTerminalLaunchPrompt(execution, handle, { freshLaunch: false })
      )
    }))
  }

  const launch =
    (intent.target.kind === 'create-worktree' && preflight.mode === 'structured') ||
    intent.target.kind === 'create-folder-workspace'
      ? beginCreatedWorkspaceLaunch(runtime, intent.agent)
      : undefined
  let placed: Awaited<ReturnType<typeof resolveWorkspace>> | undefined
  let surfacePublished = false
  let recoverableWorktreeId: string | undefined
  try {
    placed = await resolveWorkspace(execution, preflight, launch?.onWorkspaceCreated)
    if (placed.startupTerminalHandle) {
      const startup = published(execution, {
        outcome: {
          kind: 'terminal',
          handle: placed.startupTerminalHandle,
          ...(placed.startupTerminalPaneKey ? { paneKey: placed.startupTerminalPaneKey } : {})
        },
        worktreeId: placed.worktreeId,
        receipt: preflight,
        ...createdWorkspaceReport(placed),
        ...promptReceipt(intent, settledAtCreation(intent, placed))
      })
      surfacePublished = true
      launch?.release()
      const { startupTerminalHandle, startupTerminalCreation, promptRodeLaunchCommand } = placed
      return opening(
        startup,
        async () => ({
          ...startup,
          ...promptReceipt(
            intent,
            promptRodeLaunchCommand
              ? HANDED_TO_TERMINAL
              : await deliverTerminalLaunchPrompt(execution, startupTerminalHandle, {
                  freshLaunch: true,
                  terminalCreation: startupTerminalCreation
                })
          )
        }),
        startupTerminalCreation
      )
    }

    // Recover a created workspace on cancellation before an agent exists.
    recoverableWorktreeId = execution.signal?.aborted ? placed.worktreeId : undefined
    assertAgentPromptRequestActive(execution.signal)
    const settlement: AgentLaunchModeSettlement = {
      phase: intent.target.kind === 'existing' ? 'before-effects' : 'created-workspace',
      agent: intent.agent,
      workspacePath: placed.workspacePath,
      cwd: intent.cwd
    }
    execution.onStage?.('mode_settle')
    let settled =
      execution.decidedMode && intent.target.kind === 'existing'
        ? preflight
        : await resolveAgentLaunchModeOnHost(
            runtime,
            preflight,
            { worktreeId: placed.worktreeId },
            intent.agent,
            vocabulary,
            settlement
          )

    execution.onStage?.('surface_create')
    recoverableWorktreeId = placed.worktreeId
    assertAgentPromptRequestActive(execution.signal)
    let created: CreatedSurface
    try {
      created = await createSurface(execution, placed, settled)
    } catch (error) {
      if (
        settled.mode !== 'structured' ||
        !(error instanceof AgentLaunchStructuredSessionRefusedError)
      ) {
        throw error
      }
      if (
        intent.target.kind === 'existing' &&
        intent.surface === 'chat' &&
        error.refusal.createAttemptRefusedBeforeCommit
      ) {
        throw new AgentLaunchSurfaceUnavailableError(
          structuredAgentSessionRefusalMessage(error.refusal, null)?.message ?? error.message,
          error.code
        )
      }
      if (!isDefinitiveAgentSessionCreateRefusal(error.code)) {
        throw error
      }
      // Cancellation must prevent a fallback from starting a new agent and argv prompt.
      assertAgentPromptRequestActive(execution.signal)
      settled = downgradeAgentLaunchModeForStructuredRefusal(settled, vocabulary, settlement)
      created = await createTerminalSurface(execution, placed)
    }
    // Create warnings are untyped strings, so startup-failure warnings may remain stale after recovery.
    const warning = combineLaunchWarnings(placed.warning, created.warning)
    const surface = published(execution, {
      outcome: created.outcome,
      worktreeId: placed.worktreeId,
      receipt: settled,
      ...createdWorkspaceReport({ warning, setupTrustMismatch: placed.setupTrustMismatch }),
      ...promptReceipt(intent, settledAtCreation(intent, created))
    })
    surfacePublished = true
    launch?.release()
    return opening(
      surface,
      async () => ({
        ...surface,
        ...promptReceipt(intent, await settleLaunchPromptDisposal(execution, created))
      }),
      created.terminalCreation
    )
  } catch (error) {
    const createdWorktreeId = recoverableWorktreeId ?? launch?.createdWorktreeId()
    if (!surfacePublished && intent.target.kind !== 'existing' && createdWorktreeId) {
      await recoverCreatedWorkspace(execution.workspaces, createdWorktreeId)
    }
    throw error
  } finally {
    launch?.release()
  }
}

function published(execution: AgentLaunchExecution, surface: AgentLaunchResult): AgentLaunchResult {
  warnStructuredLaunchDowngrade(execution.intent.agent, surface.receipt)
  // The provisional receipt and the settled result must replay the same workspace.
  const { target } = execution.intent
  const result =
    target.kind === 'existing' && target.workspaceListId
      ? { ...surface, workspaceListId: target.workspaceListId }
      : surface
  execution.onSurfacePublished?.(result)
  return result
}

async function resolveWorkspace(
  execution: AgentLaunchExecution,
  preflight: AgentLaunchModeReceipt,
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<Awaited<ReturnType<AgentLaunchWorkspaceFactory['createWorktree']>>> {
  const { intent } = execution
  if (intent.target.kind === 'existing') {
    const { worktree: worktreeId, connectionId, workspacePath } = intent.target
    return { worktreeId, connectionId, workspacePath, startupTerminalHandle: undefined }
  }
  const workspaces = execution.workspaces
  if (!workspaces) {
    throw new Error('agent_launch_workspace_factory_required')
  }
  execution.onStage?.('worktree_create')
  const createWorkspace =
    intent.target.kind === 'create-folder-workspace'
      ? workspaces.createFolderWorkspace?.bind(workspaces)
      : workspaces.createWorktree.bind(workspaces)
  if (!createWorkspace) {
    throw new Error('agent_launch_workspace_factory_required')
  }
  const created = await createWorkspace({
    // Reserved fields must come from the launch intent, not a stale create payload.
    create: withoutReservedAgentCreateFields(intent.target.create),
    ...(onWorkspaceCreated ? { onWorkspaceCreated } : {}),
    ...(preflight.mode === 'structured' ? { promisedAgentChat: true } : {}),
    startupAgent: preflight.mode === 'structured' ? undefined : intent.agent,
    ...createLaunchPromptInputs(execution, preflight.mode),
    ...(preflight.mode === 'structured' ? {} : terminalLaunchInputs(intent))
  })
  // Without a startup terminal, no command carried the prompt; delivery is still owed.
  const { promptRodeLaunchCommand, ...rest } = created
  return rest.startupTerminalHandle && promptRodeLaunchCommand
    ? { ...rest, promptRodeLaunchCommand: true }
    : rest
}

/** Keep the structured create receipt for prompt settlement. */
export type CreatedSurface = {
  outcome: AgentLaunchResult['outcome']
  warning?: string
  terminalCreation?: RuntimeTerminalCreate
  structured?: AgentLaunchStructuredSurface
  promptRodeLaunchCommand?: boolean
}

async function createSurface(
  execution: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null },
  settled: AgentLaunchModeReceipt
): Promise<CreatedSurface> {
  const { intent, surfaces } = execution
  if (settled.mode === 'structured') {
    const reservedTabId = intent.paneKey ? parsePaneKey(intent.paneKey)?.tabId : undefined
    const session = await surfaces.createStructuredSession({
      worktreeId: workspace.worktreeId,
      agent: intent.agent,
      ...(intent.sessionOptions ? { options: intent.sessionOptions } : {}),
      ...(intent.chatOptions ? { chatOptions: intent.chatOptions } : {}),
      ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
      ...(reservedTabId ? { tabId: reservedTabId } : {}),
      ...launchPromptCreateInputs(intent, execution.signal)
    })
    return {
      outcome: {
        kind: 'structured',
        sessionId: session.sessionId,
        handle: session.handle,
        ...(session.tabId ? { tabId: session.tabId } : {})
      },
      structured: session,
      ...ignoredStructuredLaunchInputsWarning(intent)
    }
  }
  return createTerminalSurface(execution, workspace)
}

async function createTerminalSurface(
  { intent, surfaces, signal }: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null }
): Promise<CreatedSurface> {
  assertTerminalLaunchAdmissible(intent, 'terminal')
  const prompt = terminalPromptCreateInputs(intent)
  const terminal = await surfaces.createTerminalAgent({
    worktreeId: workspace.worktreeId,
    agent: intent.agent,
    ...prompt,
    ...terminalLaunchInputs(intent),
    viewMode: 'terminal',
    ...(signal ? { signal } : {})
  })
  const carried = Boolean(prompt.startupPrompt && terminal.promptRodeLaunchCommand)
  return {
    outcome: {
      kind: 'terminal',
      handle: terminal.handle,
      ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {})
    },
    terminalCreation: terminal.terminalCreation,
    ...(terminal.warning ? { warning: terminal.warning } : {}),
    ...(carried ? { promptRodeLaunchCommand: true } : {})
  }
}
