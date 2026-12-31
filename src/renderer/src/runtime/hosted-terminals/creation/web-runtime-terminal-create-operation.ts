import { buildLegacyAgentCreateTerminalParams } from './web-runtime-legacy-agent-create-params'
import { buildDefaultTerminalOptions } from '@/lib/pane-manager/pane-terminal-options'
import { createAgentSessionTerminalOptions } from './agent-launch/agent-session-terminal-options'
import { publishedTerminalColorQueryReplyColors } from '../../../components/terminal-pane/appearance/terminal-view-attributes-publisher'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { agentProviderSessionForHostEnsure } from './agent-launch/agent-session-ensure-provider-session'
import { translate } from '../../../i18n/i18n'
import { agentResumeHostAuthorityCapability } from './agent-launch/agent-resume-host-authority-capability'
import {
  createAgentSessionCreateOperation,
  withAgentSessionCreateOperationId
} from './agent-launch/agent-session-create-operation'
import { runRemoteAgentSessionLaunch } from './agent-launch/remote-agent-session-launch'
import { isRecord } from '#shared/validation/record'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { resolveWebRuntimeSessionEnvironmentId } from '../../web-session-tabs-sync/workspace-selection/web-runtime-session-workspace-routing'
import { recordWebSessionFocusIntent } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  forgetWebSessionTerminalPlacement,
  recordWebSessionTerminalPlacement,
  webTerminalMirroredTabId,
  webTerminalPlacementParentTabId
} from '../placement/web-session-terminal-placement'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  isWebRuntimeSessionActive,
  matchesWebSessionIntentOwner
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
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

type SplitAttempt = { tabId: string; accepted: boolean }
type SplitTurn = {
  previous?: Promise<SplitAttempt | undefined>
  attempt?: SplitAttempt
}

function createdAgentMove(
  args: CreateWebRuntimeSessionTerminalOnHostArgs,
  environmentId: string,
  legacyAlreadyPlacedInGroup: boolean,
  previous?: SplitAttempt
) {
  const { agentSplit, targetGroupId } = args
  const route = args.agentSource ? serverLayoutApplyRoute(environmentId, args.worktreeId) : null
  const groups = route?.serverLayout?.()?.groups
  if (!agentSplit) {
    return targetGroupId &&
      !legacyAlreadyPlacedInGroup &&
      (!args.agentSource || groups?.some((group) => group.id === targetGroupId))
      ? { kind: 'move-to-group', targetGroupId }
      : undefined
  }
  if (previous) {
    const previousId = route?.serverTabId(webTerminalMirroredTabId(previous.tabId))
    const group = previousId && groups?.find((g) => g.tabIds.includes(previousId))
    if (group && group.id !== agentSplit.sourceGroupId) {
      return { kind: 'move-to-group', targetGroupId: group.id }
    }
  }
  // A manual split or new selection can supersede the automatic split during creation.
  if (
    args.agentSource?.isCurrent() &&
    groups?.length === 1 &&
    groups[0].id === agentSplit.sourceGroupId
  ) {
    return {
      kind: 'split',
      targetGroupId: agentSplit.sourceGroupId,
      splitDirection: agentSplit.splitDirection
    }
  }
  return undefined
}

// A split can commit before either its reply or its layout frame reaches this window.
async function listedAgentGroup(
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>,
  worktreeId: string,
  tabId: string
) {
  const reply = await callEnvironment({
    method: 'session.tabs.list',
    params: { worktree: toRuntimeWorktreeSelector(worktreeId) },
    timeoutMs: 15_000
  })
  const list = reply.ok && reply.result
  if (!isRecord(list) || list.worktree !== worktreeId || !Array.isArray(list.tabGroups)) {
    return
  }
  const parent = webTerminalPlacementParentTabId(tabId)
  for (const group of list.tabGroups) {
    if (
      isRecord(group) &&
      typeof group.id === 'string' &&
      group.id &&
      Array.isArray(group.tabOrder) &&
      group.tabOrder.some(
        (id: unknown) => typeof id === 'string' && webTerminalPlacementParentTabId(id) === parent
      )
    ) {
      return { id: group.id, only: list.tabGroups.length === 1 }
    }
  }
  return undefined
}

async function placeCreatedAgent(
  args: CreateWebRuntimeSessionTerminalOnHostArgs,
  environmentId: string,
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>,
  tabId: string,
  legacyAlreadyPlacedInGroup: boolean,
  turn?: SplitTurn
) {
  const previous = turn?.previous && (await turn.previous)
  const plan = () => createdAgentMove(args, environmentId, legacyAlreadyPlacedInGroup, previous)
  let move = plan()
  if (previous && move?.kind === 'split') {
    const group = await listedAgentGroup(callEnvironment, args.worktreeId, previous.tabId).catch(
      () => undefined
    )
    move = plan()
    if (move?.kind === 'split') {
      if (!group) {
        return undefined
      }
      if (group.id !== move.targetGroupId) {
        move = { kind: 'move-to-group', targetGroupId: group.id }
      } else if (!group.only || previous.accepted) {
        return undefined
      }
    }
  }
  if (!move) {
    return args.clientTargetGroupId ?? (legacyAlreadyPlacedInGroup ? args.targetGroupId : undefined)
  }
  if (turn && move.kind === 'split') {
    turn.attempt = { tabId, accepted: false }
  }
  const response = await callEnvironment({
    method: 'session.tabs.move',
    params: { worktree: toRuntimeWorktreeSelector(args.worktreeId), tabId, ...move },
    timeoutMs: 15_000
  })
  if (turn?.attempt) {
    turn.attempt.accepted = response.ok
  }
  return move.kind === 'move-to-group' ? move.targetGroupId : undefined
}

// Only one move can split an editor while the server frame is still in flight.
const pendingAgentSplits = new Map<string, Promise<SplitAttempt | undefined>>()

export function createWebRuntimeSessionTerminalResult(
  args: CreateWebRuntimeSessionTerminalOnHostArgs
): Promise<CreatedWebRuntimeSessionTerminal> {
  const { agentSplit, environmentId, worktreeId } = args
  if (!agentSplit || !environmentId) {
    return createSessionTerminal(args)
  }
  const { pairingRevision } = captureWebSessionIntentOwner(environmentId)
  const key = JSON.stringify([environmentId, pairingRevision, worktreeId, agentSplit.sourceGroupId])
  // Start every create immediately. A failed create must pass its predecessor on to later waiters.
  const turn: SplitTurn = { previous: pendingAgentSplits.get(key) }
  const created = createSessionTerminal(args, turn)
  const lastAttempt = () => turn.attempt ?? turn.previous
  const pending = created.then(lastAttempt, lastAttempt)
  pendingAgentSplits.set(key, pending)
  void pending.then(() => {
    if (pendingAgentSplits.get(key) === pending) {
      pendingAgentSplits.delete(key)
    }
  })
  return created
}

async function createSessionTerminal(
  args: CreateWebRuntimeSessionTerminalOnHostArgs,
  turn?: SplitTurn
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
  let placementGroupId = args.clientTargetGroupId ?? args.targetGroupId
  const shouldActivate = () => args.activate !== false && args.agentSource?.isCurrent() !== false
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId, intentOwner.pairingRevision)

  let workspaceSelectionRollback: WebRuntimeSessionWorkspaceSelectionRollback | null = null
  if (args.selectWorktree !== false) {
    workspaceSelectionRollback = selectWebRuntimeSessionWorktree(args.worktreeId, environmentId)
  }
  const selection =
    args.activate !== false ? captureTerminalCreateSelection(args.worktreeId) : undefined
  let hostCreated = false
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
              args,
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
      publishCreatedTerminalSelectionTabId(selection, createdTabId)
      if (createdTabId) {
        placementGroupId = await placeCreatedAgent(
          args,
          environmentId,
          callEnvironment,
          createdTabId,
          legacyAlreadyPlacedInGroup,
          turn
        )
      }
    } else {
      const response = await callEnvironment({
        method: 'session.tabs.createTerminal',
        params: await buildPlainCreateTerminalParams(environmentId, args),
        timeoutMs: 15_000
      })
      const created = unwrapRuntimeRpcResult(
        response as RuntimeRpcResponse<RuntimeMobileSessionCreateTerminalResult>
      )
      hostCreated = true
      createdTabId = created.tab.id
      createdLeafId = created.tab.leafId
      publishCreatedTerminalSelectionTabId(selection, createdTabId)
    }
    if (placementGroupId && createdTabId) {
      // Host drops client-minted group IDs; client placement must land the mirrored tab in the requested pane.
      recordWebSessionTerminalPlacement({
        environmentId,
        worktreeId: args.worktreeId,
        hostTabId: webTerminalPlacementParentTabId(createdTabId),
        groupId: placementGroupId
      })
    }
    if (shouldActivate() && createdTabId && matchesWebSessionIntentOwner(intentOwner)) {
      // Intent lets reconciliation focus this new terminal instead of sticky-keeping the previous tab.
      recordWebSessionFocusIntent(
        intentOwner,
        args.worktreeId,
        createdTabId,
        createdLeafId,
        args.agentSource?.tabId
      )
    }
    const placementTabId =
      createdTabId && (placementGroupId || args.afterTabId) ? createdTabId : undefined
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
      expectedEnvironmentPairingRevision: intentOwner.pairingRevision,
      // Publication can beat RPC response; replay once caller intent exists.
      acceptCurrentSnapshot:
        Boolean(createdTabId) && (args.activate !== false || Boolean(placementTabId)),
      // Require a post-create list; deduped in-flight lists may predate placement.
      ...(placementTabId ? { afterCurrentInFlight: true } : {})
    })
    if (!placementTabId && createdTabId && shouldActivate()) {
      await activateFrameDrawnCreatedTerminal(
        environmentId,
        args.worktreeId,
        createdTabId,
        selection,
        shouldActivate
      )
    } else if (!placementTabId) {
      releaseTerminalCreateSelection(selection)
    }
    if (placementTabId) {
      await settleWebRuntimeTerminalPlacement(
        environmentId,
        args.worktreeId,
        webTerminalPlacementParentTabId(placementTabId),
        {
          groupId: placementGroupId,
          afterTabId: args.afterTabId,
          shouldActivate,
          selection
        }
      )
    }
    return {
      outcome: { status: 'created' },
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
      outcome: hostCreated ? { status: 'created' } : { status: 'failed', message },
      ...(createdTabId ? { hostTabId: createdTabId } : {}),
      ...(hostCreated ? {} : { hostFailed: true as const })
    }
  }
}
