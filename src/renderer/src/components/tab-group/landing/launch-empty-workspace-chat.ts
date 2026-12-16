import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import {
  captureNativeChatStagedInput,
  hasNativeChatStagedFiles,
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type EmptyChatTarget = {
  worktreeId: string
  groupId: string
  scope: string
  agent: TuiAgent
  executionHostId: ExecutionHostId
  sessionOptions?: Readonly<Record<string, string>>
}

export async function launchEmptyWorkspaceChat(
  target: EmptyChatTarget,
  ...[text, images, request]: Parameters<NativeChatStructuredComposerTransport['send']>
): Promise<boolean> {
  const { worktreeId, groupId, executionHostId, agent, scope, sessionOptions } = target
  const state = useAppStore.getState()
  if (
    state.activeWorktreeId !== worktreeId ||
    state.activeView !== 'terminal' ||
    state.unifiedTabsByWorktree[worktreeId]?.length ||
    !state.groupsByWorktree[worktreeId]?.some(
      (group) => group.id === groupId && !group.tabOrder.length
    ) ||
    resolveStructuredAgentSessionOwner(state, worktreeId) !== executionHostId ||
    (!text.trim() && images.length === 0)
  ) {
    return false
  }
  const attachments = images.map(({ path, connectionId }) => ({
    path,
    previewUri: '',
    ...(connectionId ? { connectionId } : {})
  }))
  const input = { text, attachments, skills: request?.skills }
  const draft = readNativeChatComposerDraft(scope)
  const staged = hasNativeChatStagedFiles(scope) ? captureNativeChatStagedInput(scope, input) : null
  let layoutRefused = false
  let accepted = false
  try {
    const plan = adoptAgentSessionLaunchVerdict({
      requestedSurface: 'chat',
      route: 'structured-native-chat',
      requestId: createNonSecureContextUuid(),
      worktreeId,
      executionHostId,
      agent,
      chatLaunchOptions: sessionOptions,
      prompt: text,
      promptDelivery: 'auto-submit',
      promptAttachments: attachments,
      promptSkills: input.skills,
      ...(staged
        ? {
            preparePrompt: (sessionId, host) =>
              staged.prepare(input, {
                sessionId,
                worktreeId,
                runtimeEnvironmentId: host.kind === 'environment' ? host.environmentId : null
              })
          }
        : {})
    })
    const launch = beginStructuredAgentSessionProvisionalLaunch({
      plan,
      hooks: {},
      targetGroupId: groupId,
      focusIntent: captureNativeChatComposerFocusIntent(),
      onTabOpenSettled: (_tabId, reason) => {
        layoutRefused = reason === 'layout-refused'
      }
    })
    const result = await launch?.promptDeliveryResult
    if (!result || (layoutRefused && !result.delivered)) {
      return false
    }
    // A recovery tab can own the first message even when the host rejected the send.
    accepted = Boolean(result.delivered || result.inComposer || result.recipientOwned)
    if (staged && result.inComposer && launch?.sessionId) {
      const destination = structuredAgentSessionDraftScopeKey(launch.sessionId)
      moveNativeChatStagedFiles(scope, destination)
      reconcileNativeChatStagedDraft(destination, readNativeChatComposerDraft(destination))
    }
    return accepted
  } finally {
    // The shared composer restores a refused submission after this promise resolves.
    if (staged && !accepted) {
      reconcileNativeChatStagedDraft(scope, draft)
    }
    staged?.release()
  }
}
