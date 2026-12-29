import type { RuntimeTerminalCreate } from '../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Terminal launches create agent-first worktrees; structured launches create the workspace without an agent and add chat afterwards.
 * The executor chooses; setup, default tabs, provenance and lineage use the normal create path. */

import { selectSuggestedCreatureName } from '#shared/worktree/naming/worktree-name-suggestion'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { callerLaunchSource } from '../../../../agent-launch/agent-started-telemetry'
import { buildCliWorkspaceProvenance } from '../../../../../shared/worktree/creation/cli-workspace-provenance'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import type { WorkspaceCreationsPart } from '../../../workspaces/creation/workspace-creations-part'
import {
  finishAutomationWorkspaceProvenanceRequest,
  releaseAutomationWorkspaceProvenanceRequest,
  resolveAutomationWorkspaceProvenance,
  resolveClientAutomationWorkspaceProvenance
} from '../../../../automations/ownership/workspace-provenance'
import type { AgentLaunchWorkspaceFactory } from '../../../../agent-launch/agent-launch-surface-factories'
import {
  trackWorktreeCreateRefusal,
  type WorktreeCreateRefusal
} from '../../../../agent-launch/agent-launch-not-started'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { combineLaunchWarnings } from '../../../../agent-launch/agent-launch-warnings'
import type { RpcContext } from '../../core'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import {
  buildManagedWorktreeCreateArgs,
  worktreeCreateRepoSelector
} from '../workspaces/worktree-create-args'
import {
  toAgentLaunchPreferences,
  toTerminalSessionOptionValues
} from '../../../../../shared/agent-launch/choices/agent-launch-preferences'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { agentLaunchFolderWorkspaceCreator } from './agent-launch-folder-workspace-creation'
import { agentLaunchMovesHostWindow } from './agent-launch-tab-publication'

type WorktreeCreateParams = Extract<
  AgentLaunchParams['target'],
  { kind: 'create-worktree' }
>['create']

const STRUCTURED_SETUP_WAIT_TIMEOUT_MS = 60_000

export function agentLaunchWorkspaceFactory(
  context: RpcContext,
  agent: TuiAgent,
  refusal: WorktreeCreateRefusal = trackWorktreeCreateRefusal()
): AgentLaunchWorkspaceFactory {
  return {
    createFolderWorkspace: agentLaunchFolderWorkspaceCreator(context, agent),
    createRecoveryShell: async (worktreeId) => {
      await context.runtime.parts.launches.createTerminal(`id:${worktreeId}`, {
        surfaceOwner: false
      })
    },
    createWorktree: async ({
      create,
      startupAgent,
      promisedAgentChat,
      onWorkspaceCreated,
      startupPrompt,
      startupDraft,
      agentArgs,
      cwd,
      launchSource,
      paneKey,
      options,
      accountEnv,
      listedEfforts
    }) => {
      const startupLaunchPreferences =
        startupAgent && toAgentLaunchPreferences(options, startupAgent, listedEfforts)
      const startupSessionOptions =
        startupAgent && toTerminalSessionOptionValues(options, startupAgent)
      let promptRodeLaunchCommand = false
      let startupTerminalCreation: RuntimeTerminalCreate | undefined
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: already validated by `AgentLaunch`; the executor only removed the reserved agent fields, so the rest of the payload is the parsed shape.
      const params = create as WorktreeCreateParams
      const { runtime } = context
      const repo = await runtime.showRepo(worktreeCreateRepoSelector(params)).catch(refusal.rethrow)
      if (params.autoName && isFolderRepo(repo)) {
        return refusal.rethrow(
          new OrchestrationError('invalid_argument', '--auto-name requires a Git project.')
        )
      }
      const automationProvenance =
        resolveAutomationWorkspaceProvenance({
          authority: runtime.parts.commands.automations,
          repoSelector: params.repo,
          repo,
          request: params.automationProvenanceRequest,
          ignoreUnknownAutomation: true
        }) ??
        resolveClientAutomationWorkspaceProvenance({
          authority: runtime.parts.commands.automations,
          provenance: params.clientAutomationProvenance
        })
      // Reserved before creation so a retry can recover; a failed attempt has to release it.
      try {
        const result = await runtime.parts.workspaceCreation.createManagedWorktree({
          onStartupTerminalCreated: (terminal) => {
            startupTerminalCreation = terminal
          },
          ...buildManagedWorktreeCreateArgs(
            {
              ...(agentLaunchMovesHostWindow(context) ? params : withoutHostActivation(params)),
              ...(startupAgent ? { startupAgent } : {}),
              // Only offer startupPrompt with startupAgent when the typed line can carry it.
              ...(startupPrompt ? { startupPrompt } : {}),
              ...(startupDraft ? { startupDraft } : {})
            },
            {
              automationProvenance,
              cliProvenance: buildCliWorkspaceProvenance(params.cliProvenanceRequest, {
                startupAgent: agent,
                createdAt: Date.now()
              }),
              creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context)
            },
            context
          ),
          // Pick only after replay admission. The create path checks retired names and collisions.
          ...(params.autoName
            ? {
                name: selectSuggestedCreatureName([]),
                nameWasGenerated: true,
                displayNameKind: 'generated' as const,
                branchIntent: 'create-new' as const,
                pendingFirstAgentMessageRename: true
              }
            : {}),
          ...(agentArgs !== undefined ? { startupAgentArgs: agentArgs } : {}),
          ...(startupPrompt
            ? {
                onStartupPromptCarry: (carried: boolean) => {
                  promptRodeLaunchCommand = carried
                }
              }
            : {}),
          ...(cwd ? { startupCwd: cwd } : {}),
          ...(launchSource
            ? { startupLaunchSource: callerLaunchSource(context, launchSource) }
            : {}),
          ...(paneKey ? { startupPaneKey: paneKey } : {}),
          ...(startupLaunchPreferences ? { startupLaunchPreferences } : {}),
          ...(startupSessionOptions ? { startupSessionOptions } : {}),
          ...(startupDraft && startupAgent ? { startupDraftAgent: startupAgent } : {}),
          ...(accountEnv ? { startupAccountEnv: { ...accountEnv } } : {}),
          // Record the launch's agent on the workspace even when it has no startup terminal.
          createdWithAgent: agent,
          ...(promisedAgentChat ? { promisedAgentChat } : {}),
          onWorkspaceCreated: (worktreeId) => {
            refusal.onEffectLeft()
            onWorkspaceCreated?.(worktreeId)
          },
          onUnregisteredCheckoutLeft: refusal.onEffectLeft,
          onUnregisteredBranchLeft: refusal.onEffectLeft,
          // Chats have no startup command to sequence after setup; provision setup synchronously and return its completion token.
          awaitTerminalProvisioning: true,
          observeSetupCompletion: true
        })
        if (!startupAgent) {
          await waitForStructuredSetup(runtime.parts.workspaceCreation, result.setupReceipt)
        }
        finishAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
        const warning =
          result.warnings?.reduce(
            (combined, lineage) => combineLaunchWarnings(combined, lineage.message),
            result.warning
          ) ?? result.warning
        return {
          worktreeId: result.worktree.id,
          workspacePath: result.worktree.path,
          connectionId: repo.connectionId ?? null,
          startupTerminalHandle: result.startupTerminal?.handle,
          startupTerminalCreation,
          ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {}),
          ...(result.startupTerminal?.paneKey
            ? { startupTerminalPaneKey: result.startupTerminal.paneKey }
            : {}),
          ...(warning ? { warning } : {}),
          ...(result.setupTrustMismatch ? { setupTrustMismatch: result.setupTrustMismatch } : {})
        }
      } catch (error) {
        releaseAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
        if (isFolderRepo(repo)) {
          // Its rollback does not report what it could not remove.
          throw error
        }
        return refusal.rethrow(error)
      }
    }
  }
}

/** Paired creates provision setup/default tabs in the background; split runHooks (setup plus activation) to keep setup without moving the host window. */
function withoutHostActivation(params: WorktreeCreateParams): WorktreeCreateParams {
  return {
    ...params,
    activate: false,
    runHooks: false,
    ...(params.runHooks === true ? { setupDecision: 'run' as const } : {})
  }
}

export async function waitForStructuredSetup(
  workspaceCreation: Pick<WorkspaceCreationsPart, 'waitForSetupTerminalCompletion'>,
  receipt: CreateWorktreeResult['setupReceipt']
): Promise<void> {
  if (
    !receipt ||
    receipt.startupPolicy !== 'wait-for-setup' ||
    receipt.state !== 'running' ||
    !receipt.terminalHandle
  ) {
    return
  }
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      workspaceCreation.waitForSetupTerminalCompletion(receipt.terminalHandle, abort.signal),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          abort.abort(new Error('structured_setup_wait_timeout'))
          resolve()
        }, STRUCTURED_SETUP_WAIT_TIMEOUT_MS)
      })
    ])
  } catch {
    // Setup completion is evidence, not a reason to strand a launch when the PTY disappears.
  } finally {
    clearTimeout(timer)
  }
}
