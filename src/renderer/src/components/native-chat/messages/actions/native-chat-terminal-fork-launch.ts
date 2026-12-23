import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import {
  aiVaultLaunchFailureText,
  launchAiVaultSessionAndRevealOutcome
} from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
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
  // place() writes the store, which notifies this listener again; the nested call must not recurse.
  let placing = false
  const stop = subscribeAppStoreKeys(['terminalLayoutsByTabId'], () => {
    if (placing) {
      return
    }
    placing = true
    try {
      if (place()) {
        stop()
      }
    } finally {
      placing = false
    }
  })
  // A tab that never lays out (a failed launch) must not keep a listener alive.
  setTimeout(stop, 30_000)
}

/** Copies the terminal Claude chat through `throughItemId` on its host, into the destination
 *  worktree's project when there is one, and resumes the copy in a new terminal tab there. */
export async function launchNativeChatTerminalFork(input: {
  source: NativeChatTerminalForkSource
  throughItemId: string
  destinationWorktreeId?: string
  draft?: string
  /** The copy's name, shown on its tab and given to Claude. */
  name?: string
}): Promise<NativeChatForkOutcome> {
  const state = useAppStore.getState()
  const worktreeId = input.destinationWorktreeId ?? input.source.worktreeId
  // The copy is cut and resumed on the chat's host; a destination id can repeat on another.
  const executionHostId =
    getExecutionHostIdForWorktree(state, input.source.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
  const worktree = state.getKnownWorktreeById(worktreeId, executionHostId)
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
  try {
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
    await resumeClaudeCopyInNewTerminalTab({
      worktreeId,
      sessionId: forked.sessionId,
      ...(forked.filePath ? { filePath: forked.filePath } : {}),
      cwd: worktree?.path ?? '',
      executionHostId,
      ...(input.draft ? { draft: input.draft } : {}),
      ...(input.name ? { name: input.name } : {})
    })
    return { started: true }
  } catch (error) {
    failure(error)
    return {}
  }
}

/** Resumes a copied Claude conversation, already placed on `executionHostId`, in a new terminal tab;
 *  throws when the tab doesn't open. */
export async function resumeClaudeCopyInNewTerminalTab(input: {
  worktreeId: string
  sessionId: string
  filePath?: string
  cwd: string
  executionHostId: ExecutionHostId
  draft?: string
  /** The copy's name, shown on its tab and given to Claude. */
  name?: string
}): Promise<void> {
  // The copy launches with the settings of the host that runs it, like any other CLI fork.
  const owner = captureAiVaultCliForkOwner(input.executionHostId)
  const settings = await readAiVaultCliForkLaunchSettings({
    owner,
    localSettings: useAppStore.getState().settings
  })
  const startup = buildAiVaultCliForkStartupForWorktree({
    state: useAppStore.getState(),
    worktreeId: input.worktreeId,
    session: {
      agent: 'claude',
      sessionId: input.sessionId,
      ...(input.filePath ? { filePath: input.filePath } : {}),
      cwd: input.cwd,
      codexHome: null,
      executionHostId: input.executionHostId
    },
    copied: true,
    owner,
    settings,
    ...(input.name ? { displayName: input.name } : {})
  })
  if (!startup) {
    throw new Error(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.resumeInNewCliUnavailable',
        'This session cannot be opened in the CLI.'
      )
    )
  }
  const launched = await launchAiVaultSessionAndRevealOutcome({
    agent: 'claude',
    worktreeId: input.worktreeId,
    ...startup
  })
  if ('failed' in launched) {
    throw new Error(aiVaultLaunchFailureText('claude', launched.failed))
  }
  // A paired host's tab is its mirror here, which the draft waits for.
  const { tabId, mirrored } = launched.opened
  if (tabId && !mirrored && input.name) {
    useAppStore.getState().setTabCustomTitle(tabId, input.name, { recordInteraction: false })
  }
  if (tabId && input.draft) {
    leaveDraftInNewTab(tabId, input.draft)
  }
}
