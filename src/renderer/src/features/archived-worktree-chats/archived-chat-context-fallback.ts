import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatMessage
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { updateNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { buildArchivedChatContextHandoffDraft } from './archived-chat-context-handoff'

async function loadMessagesForFallback(
  entry: ArchivedWorktreeChatEntry,
  preloadedMessages?: readonly ArchivedWorktreeChatMessage[]
): Promise<readonly ArchivedWorktreeChatMessage[]> {
  if (preloadedMessages && preloadedMessages.length > 0) {
    return preloadedMessages
  }
  const bridge = window.api?.archivedWorktreeChats
  if (!bridge) {
    return []
  }
  try {
    const result = await bridge.readTranscript({
      executionHostId: entry.executionHostId,
      agent: entry.agent,
      providerSessionId: entry.providerSessionId,
      orcaJournalSessionId: entry.orcaJournalSessionId,
      transcriptFilePath: entry.transcriptFilePath,
      fallbackPreview: entry.fallbackPreview,
      limit: 120
    })
    return result.messages
  } catch {
    return []
  }
}

/**
 * Tier 3 fallback: opens a fresh native chat tab with the same agent in `targetWorktree`
 * and populates the composer draft with prior conversation context without auto-sending.
 */
export async function launchArchivedChatContextFallback(args: {
  entry: ArchivedWorktreeChatEntry
  targetWorktree: Worktree
  preloadedMessages?: readonly ArchivedWorktreeChatMessage[]
}): Promise<boolean> {
  const { entry, targetWorktree, preloadedMessages } = args
  const messages = await loadMessagesForFallback(entry, preloadedMessages)
  const draftText = buildArchivedChatContextHandoffDraft(entry, messages)
  const requestId = `archived-chat-fallback:${entry.id}:${Date.now()}`

  const plan = adoptAgentSessionLaunchVerdict({
    route: 'structured-native-chat',
    requestId,
    agent: entry.agent,
    worktreeId: targetWorktree.id,
    executionHostId: entry.executionHostId
  })

  const writeDraftForSession = (sessionId: string): void => {
    const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
    updateNativeChatComposerDraft(
      scopeKey,
      {
        text: draftText,
        images: [],
        owner: {
          workspaceId: targetWorktree.id,
          executionHostId: entry.executionHostId
        }
      },
      'immediate'
    )
  }

  let draftWritten = false
  const launch = beginStructuredAgentSessionProvisionalLaunch({
    plan,
    hooks: {
      onStructuredReady: (sessionId) => {
        if (!draftWritten) {
          draftWritten = true
          writeDraftForSession(sessionId)
        }
      }
    },
    beforeOpen: () => {
      if (useAppStore.getState().activeWorktreeId !== targetWorktree.id) {
        return (
          activateAndRevealWorkspace(targetWorktree.id, {
            executionHostId: entry.executionHostId
          }) !== false
        )
      }
      return true
    }
  })

  if (!launch) {
    toast.error(
      translate(
        'archivedWorktreeChats.resume.fallbackLaunchFailed',
        'Could not open a new chat tab in the target workspace.'
      )
    )
    return false
  }

  const settlement = await launch.settlement
  if (settlement.kind === 'structured' || settlement.kind === 'visibility-unknown') {
    if (!draftWritten) {
      draftWritten = true
      writeDraftForSession(settlement.sessionId)
    }
    toast.info(
      translate(
        'archivedWorktreeChats.resume.fallbackDraftApplied',
        'Direct resume is unavailable for this archived session. History context has been placed in the new chat composer.'
      )
    )
    return true
  }

  toast.error(
    translate(
      'archivedWorktreeChats.resume.fallbackLaunchFailed',
      'Could not open a new chat tab in the target workspace.'
    )
  )
  return false
}
