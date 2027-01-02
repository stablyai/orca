import { buildLegacyAgentCreateTerminalParams } from './web-runtime-legacy-agent-create-params'
import { buildDefaultTerminalOptions } from '@/lib/pane-manager/pane-terminal-options'
import { createAgentSessionTerminalOptions } from './agent-launch/agent-session-terminal-options'
import { publishedTerminalColorQueryReplyColors } from '../../../components/terminal-pane/appearance/terminal-view-attributes-publisher'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { errorMessage } from '#shared/errors/error-message'
import { agentProviderSessionForHostEnsure } from './agent-launch/agent-session-ensure-provider-session'
import { useAppStore } from '@/store/index'
import { agentResumeHostAuthorityCapability } from './agent-launch/agent-resume-host-authority-capability'
import {
  createAgentSessionCreateOperation,
  withAgentSessionCreateOperationId
} from './agent-launch/agent-session-create-operation'
import { runRemoteAgentSessionLaunch } from './agent-launch/remote-agent-session-launch'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { recordWebSessionFocusIntent } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  currentWebSessionTerminalUserMoveSeq,
  forgetWebSessionTerminalPlacement,
  hasPendingWebSessionTerminalUserMove,
  hasWebSessionTerminalUserMovedSince,
  recordWebSessionTerminalPlacement,
  waitForPendingWebSessionTerminalUserMoves,
  webTerminalPlacementParentTabId
} from '../placement/web-session-terminal-placement'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import type {
  CreatedAgentTerminalIdentity,
  CreatedWebRuntimeSessionTerminal,
  CreateWebRuntimeSessionTerminalOnHostArgs
} from './terminal-create-contracts'
import {
  restoreActiveWorkspaceSelection,
  selectWebRuntimeSessionWorktree,
  type WebRuntimeSessionWorkspaceSelectionRollback
} from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-selection'
import {
  createdTerminalLeafId,
  readCreatedAgentTerminalIdentity
} from './web-runtime-terminal-identity'
import {
  activateFrameDrawnCreatedTerminal,
  captureTerminalCreateSelection,
  publishCreatedTerminalSelectionTabId,
  releaseTerminalCreateSelection,
  settleWebRuntimeTerminalPlacement
} from '../placement/web-runtime-terminal-placement-settlement'
import { buildPlainCreateTerminalParams } from './web-runtime-plain-terminal-create-params'
import {
  createAgentSessionTrustWorktreeOptions,
  agentSessionCreateRequest
} from './agent-launch/agent-session-create-request'
import { resolveWebRuntimeTerminalTargetGroupId } from './web-runtime-terminal-lone-pane-target'
import {
  disconnectedWebRuntimeTerminalOutcome,
  resolveConnectedWebRuntimeEnvironmentId
} from './web-runtime-terminal-connected-environment'

async function moveCreatedAgentTabToTargetGroup(args: {
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>
  worktreeId: string
  createdTabId: string
  targetGroupId: string
  createMoveSeq: number
}): Promise<boolean> {
  const { callEnvironment, worktreeId, createdTabId, targetGroupId, createMoveSeq } = args
  if (hasPendingWebSessionTerminalUserMove({ worktreeId, hostTabId: createdTabId })) {
    const settled = await waitForPendingWebSessionTerminalUserMoves({
      worktreeId,
      hostTabId: createdTabId,
      sinceSeq: createMoveSeq
    })
    if (!settled) {
      return true
    }
    if (
      hasWebSessionTerminalUserMovedSince({
        worktreeId,
        hostTabId: createdTabId,
        sinceSeq: createMoveSeq
      })
    ) {
      return false
    }
  }
  await callEnvironment({
    method: 'session.tabs.move',
    params: {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      tabId: createdTabId,
      targetGroupId,
      kind: 'move-to-group'
    },
    timeoutMs: 15_000
  })
  return false
}

export async function createWebRuntimeSessionTerminalResult(
  args: CreateWebRuntimeSessionTerminalOnHostArgs
): Promise<CreatedWebRuntimeSessionTerminal> {
  const environmentId = resolveConnectedWebRuntimeEnvironmentId(args.environmentId)
  if (!environmentId) {
    return { outcome: disconnectedWebRuntimeTerminalOutcome() }
  }
  const { targetGroupId, mintedGroupId } = resolveWebRuntimeTerminalTargetGroupId(args)
  const intentOwner = captureWebSessionIntentOwner(environmentId)
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId, intentOwner.pairingRevision)

  let workspaceSelectionRollback: WebRuntimeSessionWorkspaceSelectionRollback | null = null
  if (args.selectWorktree !== false) {
    workspaceSelectionRollback = selectWebRuntimeSessionWorktree(args.worktreeId, environmentId)
  }
  const selection =
    args.activate !== false ? captureTerminalCreateSelection(args.worktreeId) : undefined
  const createMoveSeq = currentWebSessionTerminalUserMoveSeq()
  const hasUserMoved = (hostTabId: string): boolean =>
    hasWebSessionTerminalUserMovedSince({
      worktreeId: args.worktreeId,
      hostTabId: webTerminalPlacementParentTabId(hostTabId),
      sinceSeq: createMoveSeq
    })
  let hostCreated = false
  let placementTimedOutOnUserMove = false
  let createdTabId: string | undefined
  let createdLeafId: string | undefined
  try {
    const agent = args.launchAgent ?? args.agent
    if (agent) {
      // Paired panes retain the default keyboard advertisement, including on Windows clients.
      const keyboardProtocol = buildDefaultTerminalOptions().vtExtensions?.kittyKeyboard
      const terminalOptions = createAgentSessionTerminalOptions(
        keyboardProtocol,
        publishedTerminalColorQueryReplyColors()
      )
      const trustOptions = createAgentSessionTrustWorktreeOptions(args.trustWorktreeId)
      let legacyAlreadyPlacedInGroup = false
      // Keep legacy placement until structured creation supports afterTabId.
      // Focus belongs to this client; headless hosts have no renderer.
      // Rebuilding prepared commands under host authority can discard prompts/delivery flags.
      const mustUseLegacyAgentCreate = args.preparedAgentCommand || args.afterTabId
      const hostAuthority = mustUseLegacyAgentCreate
        ? undefined
        : args.agentSessionKind === 'resume'
          ? args.providerSession
            ? async () =>
                readCreatedAgentTerminalIdentity(
                  unwrapRuntimeRpcResult(
                    await callEnvironment({
                      method: 'terminal.ensureAgentSession',
                      params: {
                        ...(await terminalOptions(environmentId)),
                        // Omit agentArgs: the host resumes with its own arguments and permission.
                        kind: 'explicit',
                        worktree: toRuntimeWorktreeSelector(args.worktreeId),
                        agent,
                        providerSession: await agentProviderSessionForHostEnsure(
                          environmentId,
                          args.providerSession!
                        ),
                        ...(args.launchConfig?.ompResumeFilePath
                          ? { ompResumeFilePath: args.launchConfig.ompResumeFilePath }
                          : {}),
                        ...(args.launchPreferences
                          ? { launchPreferences: args.launchPreferences }
                          : {}),
                        presentation: 'background'
                      },
                      timeoutMs: 15_000
                    })
                  )
                )
            : undefined
          : async () =>
              await createAgentSessionCreateOperation().run(async (clientOperationId) =>
                readCreatedAgentTerminalIdentity(
                  unwrapRuntimeRpcResult(
                    await callEnvironment({
                      method: 'terminal.createAgentSession',
                      params: withAgentSessionCreateOperationId(
                        {
                          ...(await terminalOptions(environmentId)),
                          ...(args.trustWorktreeId ? await trustOptions(environmentId) : {}),
                          ...agentSessionCreateRequest({
                            ...args,
                            agent,
                            agentArgs: args.agentArgs
                          }),
                          ...(args.cwd ? { startupCwd: args.cwd } : {}),
                          ...(args.viewMode ? { viewMode: args.viewMode } : {})
                        },
                        clientOperationId
                      ),
                      timeoutMs: 15_000
                    })
                  )
                )
              )
      const resumeHostAuthorityCapability =
        args.agentSessionKind === 'resume' ? agentResumeHostAuthorityCapability(agent) : undefined
      const created = await runRemoteAgentSessionLaunch<{
        terminal: CreatedAgentTerminalIdentity
        adopted?: true
      }>({
        environmentId,
        ...(hostAuthority ? { hostAuthority } : {}),
        ...((resumeHostAuthorityCapability ?? args.agentSessionCreateCapability)
          ? {
              hostAuthorityCapability:
                resumeHostAuthorityCapability ?? args.agentSessionCreateCapability
            }
          : {}),
        legacy: async () => {
          const legacyAgentLaunch = await args.legacyAgentLaunch?.()
          const response = await callEnvironment({
            method: 'session.tabs.createTerminal',
            params: buildLegacyAgentCreateTerminalParams(
              { ...args, targetGroupId },
              legacyAgentLaunch,
              args.trustWorktreeId ? await trustOptions(environmentId) : {}
            ),
            timeoutMs: 15_000
          })
          const legacyCreated = unwrapRuntimeRpcResult(
            response as RuntimeRpcResponse<RuntimeMobileSessionCreateTerminalResult>
          )
          legacyAlreadyPlacedInGroup = true
          return {
            terminal: {
              tabId: legacyCreated.tab.id,
              leafId: legacyCreated.tab.leafId
            }
          }
        }
      })
      hostCreated = true
      createdTabId = created.terminal.tabId
      createdLeafId = legacyAlreadyPlacedInGroup
        ? created.terminal.leafId
        : createdTerminalLeafId(created.terminal)
      publishCreatedTerminalSelectionTabId(
        selection,
        createdTabId,
        created.adopted ? undefined : createdLeafId
      )
      if (
        targetGroupId &&
        createdTabId &&
        !legacyAlreadyPlacedInGroup &&
        !hasUserMoved(createdTabId)
      ) {
        placementTimedOutOnUserMove = await moveCreatedAgentTabToTargetGroup({
          callEnvironment,
          worktreeId: args.worktreeId,
          createdTabId,
          targetGroupId,
          createMoveSeq
        })
      }
    } else {
      const response = await callEnvironment({
        method: 'session.tabs.createTerminal',
        params: await buildPlainCreateTerminalParams(environmentId, { ...args, targetGroupId }),
        timeoutMs: 15_000
      })
      const created = unwrapRuntimeRpcResult(
        response as RuntimeRpcResponse<RuntimeMobileSessionCreateTerminalResult>
      )
      hostCreated = true
      createdTabId = created.tab.id
      createdLeafId = created.tab.leafId
      publishCreatedTerminalSelectionTabId(selection, createdTabId, createdLeafId)
    }
    if (
      targetGroupId &&
      createdTabId &&
      !placementTimedOutOnUserMove &&
      !hasUserMoved(createdTabId)
    ) {
      // Host drops client-minted group IDs; client placement must land the mirrored tab in the requested pane.
      recordWebSessionTerminalPlacement({
        environmentId,
        worktreeId: args.worktreeId,
        hostTabId: webTerminalPlacementParentTabId(createdTabId),
        groupId: targetGroupId
      })
    }
    if (args.activate !== false && createdTabId && matchesWebSessionIntentOwner(intentOwner)) {
      // Intent lets reconciliation focus this new terminal instead of sticky-keeping the previous tab.
      recordWebSessionFocusIntent(intentOwner, args.worktreeId, createdTabId, createdLeafId)
    }
    const placementTabId =
      createdTabId && (targetGroupId || args.afterTabId) ? createdTabId : undefined
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
      expectedEnvironmentPairingRevision: intentOwner.pairingRevision,
      // Publication can beat RPC response; replay once caller intent exists.
      acceptCurrentSnapshot:
        Boolean(createdTabId) && (args.activate !== false || Boolean(placementTabId)),
      // Require a post-create list; deduped in-flight lists may predate placement.
      ...(placementTabId ? { afterCurrentInFlight: true } : {})
    })
    if (!placementTabId && createdTabId && args.activate !== false) {
      await activateFrameDrawnCreatedTerminal(
        environmentId,
        args.worktreeId,
        createdTabId,
        selection
      )
    } else if (!placementTabId) {
      releaseTerminalCreateSelection(selection)
    }
    if (placementTabId) {
      if (placementTimedOutOnUserMove) {
        releaseTerminalCreateSelection(selection)
      } else {
        await settleWebRuntimeTerminalPlacement(
          environmentId,
          args.worktreeId,
          webTerminalPlacementParentTabId(placementTabId),
          {
            groupId: targetGroupId,
            afterTabId: args.afterTabId,
            activate: args.activate !== false,
            selection,
            createMoveSeq
          }
        )
      }
    }
    return {
      outcome: { status: 'created', ...(createdLeafId ? { leafId: createdLeafId } : {}) },
      ...(createdTabId ? { hostTabId: createdTabId } : {})
    }
  } catch (error) {
    releaseTerminalCreateSelection(selection)
    const message = errorMessage(error)
    console.warn(
      hostCreated
        ? '[web-runtime-session] terminal created but reconciliation failed:'
        : '[web-runtime-session] failed to create terminal:',
      message
    )
    if (createdTabId) {
      // Expire create placement or later user drags can be yanked back.
      forgetWebSessionTerminalPlacement({
        environmentId,
        worktreeId: args.worktreeId,
        hostTabId: webTerminalPlacementParentTabId(createdTabId)
      })
    }
    if (!hostCreated) {
      if (workspaceSelectionRollback) {
        restoreActiveWorkspaceSelection(workspaceSelectionRollback)
      }
      if (mintedGroupId) {
        // Why: nothing ever reached the pane this call split off, so leaving it strands an
        // empty second pane the user has to close by hand. Non-empty groups are a no-op.
        useAppStore.getState().closeEmptyGroup(args.worktreeId, mintedGroupId)
      }
    }
    // Accepted creation must not report failure and invite duplicate agent retries with new operation IDs.
    return {
      outcome: hostCreated
        ? { status: 'created', ...(createdLeafId ? { leafId: createdLeafId } : {}) }
        : { status: 'failed', message },
      ...(createdTabId ? { hostTabId: createdTabId } : {}),
      ...(hostCreated ? {} : { hostFailed: true as const })
    }
  }
}
