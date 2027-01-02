import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import {
  applyPairedLocalTabTargetAfterReply,
  canUseSharedPairedLocalSplitLayout
} from '../../workspace-layout/server/paired-local-split-layout-controller'
import { isSeparatePairedSplitLayoutActiveForHost } from '../../workspace-layout/server/paired-local-split-layout-pending'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import {
  runWithBatchPlacementRepair,
  type TerminalCreateSelection
} from '../placement/web-runtime-terminal-create-selection'
import { useAppStore } from '../../../store/index'
import { buildLegacyAgentCreateTerminalParams } from './web-runtime-legacy-agent-create-params'
import { buildDefaultTerminalOptions } from '@/lib/pane-manager/pane-terminal-options'
import { createAgentSessionTerminalOptions } from './agent-launch/agent-session-terminal-options'
import { publishedTerminalColorQueryReplyColors } from '../../../components/terminal-pane/appearance/terminal-view-attributes-publisher'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { errorMessage } from '#shared/errors/error-message'
import { agentProviderSessionForHostEnsure } from './agent-launch/agent-session-ensure-provider-session'
import { translate } from '../../../i18n/i18n'
import { agentResumeHostAuthorityCapability } from './agent-launch/agent-resume-host-authority-capability'
import {
  createAgentSessionCreateOperation,
  withAgentSessionCreateOperationId
} from './agent-launch/agent-session-create-operation'
import { runRemoteAgentSessionLaunch } from './agent-launch/remote-agent-session-launch'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { resolveWebRuntimeSessionEnvironmentId } from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-routing'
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
  isWebRuntimeSessionActive,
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

function placeSeparateCreatedTerminalInLocalGroup(options: {
  environmentId: string
  worktreeId: string
  parentTabId: string
  targetGroupId?: string
  afterTabId?: string
  selection: TerminalCreateSelection | undefined
}): void {
  const route = serverLayoutApplyRoute(options.environmentId, options.worktreeId)
  runWithBatchPlacementRepair(options.selection, () => {
    applyPairedLocalTabTargetAfterReply({
      environmentId: options.environmentId,
      worktreeId: options.worktreeId,
      tabId: toWebTerminalSurfaceTabId(options.parentTabId),
      ...(options.targetGroupId ? { targetGroupId: options.targetGroupId } : {}),
      ...(options.afterTabId !== undefined ? { afterTabId: options.afterTabId } : {}),
      activate: false,
      moveLocalTabToGroup: route?.moveLocalTabToGroup,
      redraw: route?.redraw
    })
  })
}

export async function createWebRuntimeSessionTerminalResult(
  args: CreateWebRuntimeSessionTerminalOnHostArgs
): Promise<CreatedWebRuntimeSessionTerminal> {
  const environmentId = resolveWebRuntimeSessionEnvironmentId(args.environmentId, null)
  if (!environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return {
      outcome: {
        status: 'failed',
        message: translate(
          'auto.runtime.webRuntimeSession.remoteHostDisconnected',
          'The workspace is not connected to a remote Orca host.'
        )
      }
    }
  }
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
    const separateSplitLayout =
      isSeparatePairedSplitLayoutActiveForHost(
        useAppStore.getState().settings,
        environmentId,
        args.worktreeId
      ) && canUseSharedPairedLocalSplitLayout(environmentId, args.worktreeId)
    const serverCreateArgs = separateSplitLayout
      ? { ...args, targetGroupId: undefined, afterTabId: undefined }
      : args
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
              serverCreateArgs,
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
        !separateSplitLayout &&
        args.targetGroupId &&
        createdTabId &&
        !legacyAlreadyPlacedInGroup &&
        !hasUserMoved(createdTabId)
      ) {
        placementTimedOutOnUserMove = await moveCreatedAgentTabToTargetGroup({
          callEnvironment,
          worktreeId: args.worktreeId,
          createdTabId,
          targetGroupId: args.targetGroupId,
          createMoveSeq
        })
      }
    } else {
      const response = await callEnvironment({
        method: 'session.tabs.createTerminal',
        params: await buildPlainCreateTerminalParams(environmentId, serverCreateArgs),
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
      (args.targetGroupId || (separateSplitLayout && args.afterTabId)) &&
      createdTabId &&
      !placementTimedOutOnUserMove &&
      !hasUserMoved(createdTabId)
    ) {
      const parentTabId = webTerminalPlacementParentTabId(createdTabId)
      if (separateSplitLayout) {
        placeSeparateCreatedTerminalInLocalGroup({
          environmentId,
          worktreeId: args.worktreeId,
          parentTabId,
          ...(args.targetGroupId ? { targetGroupId: args.targetGroupId } : {}),
          ...(args.afterTabId ? { afterTabId: args.afterTabId } : {}),
          selection
        })
      }
      if (args.targetGroupId) {
        // Host drops client-minted group IDs; client placement must land the mirrored tab in the requested pane.
        recordWebSessionTerminalPlacement({
          environmentId,
          worktreeId: args.worktreeId,
          hostTabId: parentTabId,
          groupId: args.targetGroupId
        })
      }
    }
    if (args.activate !== false && createdTabId && matchesWebSessionIntentOwner(intentOwner)) {
      // Intent lets reconciliation focus this new terminal instead of sticky-keeping the previous tab.
      recordWebSessionFocusIntent(intentOwner, args.worktreeId, createdTabId, createdLeafId)
    }
    const placementTabId =
      createdTabId && (args.targetGroupId || args.afterTabId) ? createdTabId : undefined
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
            groupId: args.targetGroupId,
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
    if (!hostCreated && workspaceSelectionRollback) {
      restoreActiveWorkspaceSelection(workspaceSelectionRollback)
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
