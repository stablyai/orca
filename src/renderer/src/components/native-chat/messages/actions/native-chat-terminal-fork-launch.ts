import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { updateNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatForkOutcome } from './native-chat-fork-launch'

/** The terminal chat a fork copies: its Claude conversation file on the chat's host. */
export type NativeChatTerminalForkSource = {
  sessionId: string
  transcriptPath: string
  worktreeId: string
}

function failure(error: unknown): void {
  toast.error(translate('components.native-chat.fork.terminalFailed', 'Couldn’t fork this chat'), {
    description: error instanceof Error ? error.message : undefined
  })
}

/** Puts `draft` in the new tab's chat composer once its pane exists, and shows the tab as chat. */
function leaveDraftInNewTab(tabId: string, draft: string): void {
  const place = (): boolean => {
    const state = useAppStore.getState()
    const root = state.terminalLayoutsByTabId[tabId]?.root
    let node = root
    while (node && node.type !== 'leaf') {
      node = node.first
    }
    if (!node) {
      return false
    }
    state.setTabViewMode(tabId, 'chat')
    updateNativeChatComposerDraft(`${tabId}:${node.leafId}`, { text: draft }, 'immediate')
    return true
  }
  if (place()) {
    return
  }
  let placed = false
  const stop = subscribeAppStoreKeys(['terminalLayoutsByTabId'], () => {
    if (!placed && place()) {
      placed = true
      stop()
    }
  })
  // A tab that never lays out (a failed launch) must not keep a listener alive, nor lose the draft silently.
  setTimeout(() => {
    if (placed) {
      return
    }
    stop()
    toast.message(
      translate(
        'components.native-chat.fork.draftNotPlaced',
        'Your message wasn’t added to the new chat'
      ),
      {
        action: {
          label: translate('components.native-chat.fork.draftCopy', 'Copy message'),
          onClick: () =>
            void copyClipboardText({
              text: draft,
              failureMessage: translate(
                'components.native-chat.fork.draftCopyFailed',
                'Couldn’t copy the message'
              )
            })
        }
      }
    )
  }, 30_000)
}

/** Copies the terminal Claude chat through `throughItemId` on its host, into the destination
 *  worktree's project when there is one, and resumes the copy in a new terminal tab there. */
export async function launchNativeChatTerminalFork(input: {
  source: NativeChatTerminalForkSource
  throughItemId: string
  destinationWorktreeId?: string
  draft?: string
}): Promise<NativeChatForkOutcome> {
  const state = useAppStore.getState()
  const worktreeId = input.destinationWorktreeId ?? input.source.worktreeId
  const worktree = state.getKnownWorktreeById(worktreeId)
  // Without the destination's folder the copy would land where Claude in that worktree can't find it.
  if (input.destinationWorktreeId && !worktree) {
    failure(
      new Error(
        translate(
          'components.native-chat.fork.terminalNoWorktree',
          'The new worktree isn’t available yet. Try again.'
        )
      )
    )
    return {}
  }
  const executionHostId =
    getExecutionHostIdForWorktree(state, input.source.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
  try {
    const owner = captureAiVaultCliForkOwner(executionHostId)
    // Read before the copy: a paired host's copy must not be made for a launch it would refuse.
    const settings = await readAiVaultCliForkLaunchSettings({
      owner,
      localSettings: state.settings
    })
    const prepared = await window.api.aiVault.prepareSessionResume({
      agent: 'claude',
      sessionId: input.source.sessionId,
      filePath: input.source.transcriptPath,
      codexHome: null,
      executionHostId,
      fork: true,
      forkThroughEntryId: input.throughItemId,
      ...(input.destinationWorktreeId && worktree ? { destinationCwd: worktree.path } : {})
    })
    const forked = prepared.forkedSession
    if (!forked) {
      throw new Error(
        translate(
          'components.native-chat.fork.terminalHostTooOld',
          'Update Orca on the host that runs this chat, then fork again.'
        )
      )
    }
    const startup = buildAiVaultCliForkStartupForWorktree({
      state: useAppStore.getState(),
      worktreeId,
      session: {
        agent: 'claude',
        sessionId: forked.sessionId,
        ...(forked.filePath ? { filePath: forked.filePath } : {}),
        cwd: worktree?.path ?? '',
        codexHome: null,
        executionHostId
      },
      copied: true,
      owner,
      settings
    })
    if (!startup) {
      throw new Error(
        translate('components.native-chat.fork.terminalFailed', 'Couldn’t fork this chat')
      )
    }
    const tabId = await launchAiVaultSessionAndReveal({ agent: 'claude', worktreeId, ...startup })
    if (tabId && input.draft) {
      leaveDraftInNewTab(tabId, input.draft)
    }
  } catch (error) {
    failure(error)
  }
  return {}
}
