import { useLayoutEffect, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatMediaNote } from '../native-chat-media-notes'
import { videoNotesText } from './video-tab-notes-text'
import { isStructuredTab } from '../../../../../../../shared/agent-session/view/structured-agent-session-tab'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../../../shared/workspace-layout/stable-pane-id'
import { stripHiddenPromptCharacters } from '../../../../../../../shared/text/prompt-hidden-characters'
import { isSlashCommandDraft } from '../../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { useAppStore } from '@/store'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { load } from '../../../drafts/native-chat-composer-draft-memory'
import type { NativeChatMediaViewerProps } from '../native-chat-media-viewer-props'
import { openAddToChatMenuAt } from '../../../selection-quotes/add-to-chat-point-menu'

type VideoTab = NonNullable<NativeChatMediaViewerProps['videoTab']>

/** A file tab has no enclosing chat. Never guess between multiple composers. */
function singleComposer(worktreeId: string, tabId?: string): string | null {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const owner = tabs.find((tab) => tab.id === tabId && tab.contentType === 'editor')
  if (!owner) {
    return null
  }
  let scope: string | null = null
  for (const tab of tabs) {
    let candidate: string
    if (isStructuredTab(tab)) {
      candidate = structuredAgentSessionDraftScopeKey(tab.entityId)
    } else if (tab.contentType === 'terminal' && tab.viewMode === 'chat') {
      const leaf = state.terminalLayoutsByTabId[tab.entityId]?.chatLeafId
      if (!leaf || !isTerminalLeafId(leaf)) {
        return null
      }
      candidate = makePaneKey(tab.entityId, leaf)
    } else {
      continue
    }
    if (tab.executionHostId !== owner.executionHostId || (scope && scope !== candidate)) {
      return null
    }
    scope = candidate
  }
  return scope
}

function videoTabDestination({ worktreeId, tabId }: VideoTab) {
  const placement = tabId && editorTabWorkspace(useAppStore.getState().unifiedTabsByWorktree, tabId)
  const workspace = placement || worktreeId
  return { worktreeId: workspace, scope: singleComposer(workspace, tabId) }
}

function saveVideoTabToComposer(
  videoTab: VideoTab,
  original: ReturnType<typeof videoTabDestination>,
  quote: string,
  opener: Element | null
): boolean {
  const { worktreeId, scope } = videoTabDestination(videoTab)
  const { text, removed } = stripHiddenPromptCharacters(quote)
  const draft = scope ? readNativeChatComposerDraft(scope).text : ''
  if (
    scope &&
    scope === original.scope &&
    worktreeId === original.worktreeId &&
    load.hydrated &&
    !load.gaveUp &&
    !removed &&
    !isSlashCommandDraft(draft)
  ) {
    if (!`\n\n${draft}\n\n`.includes(`\n\n${text}\n\n`)) {
      appendToNativeChatComposerDraft(scope, { text })
    }
    return true
  }
  const anchor = opener?.getBoundingClientRect()
  openAddToChatMenuAt(
    {
      worktreeId,
      quote,
      launchSource: 'notes_send',
      x: anchor?.left ?? window.innerWidth / 2,
      y: anchor?.bottom ?? window.innerHeight / 2
    },
    opener
  )
  return false
}

export function useVideoTabSave(
  videoTab: VideoTab | undefined,
  notes: readonly NativeChatMediaNote[],
  opener: RefObject<Element | null>,
  t: Translate
): (() => void) | null {
  const [destination] = useState(() => (videoTab ? videoTabDestination(videoTab) : null))
  // A refresh or rename can remount the tab without going through Close.
  useLayoutEffect(() => videoTab?.onDraft(notes), [videoTab, notes])
  if (!videoTab || !destination || notes.length === 0) {
    return null
  }
  return () => {
    const quote = videoNotesText(videoTab.filePath, notes)
    if (saveVideoTabToComposer(videoTab, destination, quote, opener.current)) {
      toast.success(t('components.native-chat.notes.savedToDraft', 'Video notes saved to draft'))
    }
  }
}
