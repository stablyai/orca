import { selectsInList } from '../../../../bots/team-share/teammate-rules'
import { terminalCreateFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { chatForkImportLaunchOption } from '../../../../ai-vault/fork-transfer/chat-fork-transfer-ownership'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { resolveRuntimeNavigationTarget } from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { CreateTerminalTab } from '../../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import { parseResumeInvocations } from '../../../../ai-vault/structured-sessions/resume-invocations'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../../ai-vault/structured-sessions/structured-session-ownership'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { resolveSessionTabTarget } from './session-tab-target'

export const SESSION_TAB_CREATE_TERMINAL_METHOD = defineLayoutWriteMethod({
  name: 'session.tabs.createTerminal',
  requires: terminalCreateFeatureRequirement,
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: CreateTerminalTab,
  handler: async (params, context) => {
    const { runtime, signal, clientKind, clientCapabilities } = context
    // A teammate's grant covers the destination, not the host owner's saved terminal transcripts.
    if (params.sourceChatFork?.throughEntryId && context.callerScope?.kind === 'bot-share') {
      throw new Error('chat_fork_source_unavailable')
    }
    const tabTarget = await resolveSessionTabTarget(params, context)
    if (params.command && parseResumeInvocations(params.command).length > 0) {
      const workspace = await runtime.parts.catalog
        .resolveTerminalWorkspaceLaunchScope(params.worktree, undefined, { readOnly: true })
        .catch(() => null)
      await (workspace
        ? runtime.parts.launches.checkFreshTerminalStart(
            workspace,
            params.cwd || workspace.path,
            undefined,
            {
              command: params.command,
              shellOverride: params.shell
            }
          )
        : assertLegacyAiVaultResumeCommandAllowed(params.command, () =>
            runtime.parts.chatHost.ensureStructuredAgentSessionHost()
          ))
    }
    return runtime.parts.mobileTerminals.createMobileSessionTerminal(params.worktree, {
      ...(params.sourceChatFork ? { sourceChatFork: params.sourceChatFork } : {}),
      ...chatForkImportLaunchOption(params.sourceChatImport, context),
      ...(params.forkName ? { forkName: params.forkName } : {}),
      terminalImageViewerSupported: terminalImageViewerSupported(context),
      afterTabId: params.afterTabId,
      targetGroupId: params.targetGroupId,
      command: params.command,
      ...(params.shell ? { shellOverride: params.shell } : {}),
      cwd: params.cwd,
      ...(params.env ? { env: params.env } : {}),
      ...(params.envToDelete ? { envToDelete: params.envToDelete } : {}),
      startupCommandDelivery: params.startupCommandDelivery,
      agent: params.agent,
      ...(params.agentPrompt !== undefined ? { agentPrompt: params.agentPrompt } : {}),
      ...(params.launchConfig ? { launchConfig: params.launchConfig } : {}),
      ...(params.launchToken ? { launchToken: params.launchToken } : {}),
      ...(params.resumeProviderSession
        ? { resumeProviderSession: params.resumeProviderSession }
        : {}),
      ...(params.launchAgent ? { launchAgent: params.launchAgent } : {}),
      ...(params.trustWorktreeId ? { trustWorktreeId: params.trustWorktreeId } : {}),
      ...(params.viewMode ? { viewMode: params.viewMode } : {}),
      activate: params.activate,
      select: params.select,
      clientNavigationId: tabTarget.clientNavigationId,
      navigation: resolveRuntimeNavigationTarget({
        navigation: params.navigation,
        clientKind
      }),
      clientMutationId: params.clientMutationId,
      person: tabTarget.person,
      // Someone else's list (a viewed or watched one) takes it unselected; the caller picks it.
      selectsList: selectsInList(
        context.callerScope,
        tabTarget.person === 'owner' ? 'host' : tabTarget.person
      ),
      ...(tabTarget.clientNavigationId
        ? {
            supportsSplitGroupPlacement:
              clientCapabilities?.includes(
                SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY
              ) === true
          }
        : {}),
      // Cancel surface waits on disconnect rather than timing out and rolling back a live tab (#7718).
      signal
    })
  }
})
