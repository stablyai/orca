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
function videoTabDestination({ worktreeId: ownerId, tabId }: VideoTab) {
  const state = useAppStore.getState()
  const worktreeId = (tabId && editorTabWorkspace(state.unifiedTabsByWorktree, tabId)) || ownerId
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const owner = tabs.find((tab) => tab.id === tabId && tab.contentType === 'editor')
  const host = owner?.executionHostId
  const unresolved = { worktreeId, host, scope: null }
  if (!owner) {
    return unresolved
  }
  let scope: string | null = null
  for (const tab of tabs) {
    if (tab.executionHostId !== owner.executionHostId) {
      continue
    }
    let candidate: string
    if (isStructuredTab(tab)) {
      candidate = structuredAgentSessionDraftScopeKey(tab.entityId)
    } else if (tab.contentType === 'terminal' && tab.viewMode === 'chat') {
      const leaf = state.terminalLayoutsByTabId[tab.entityId]?.chatLeafId
      if (!leaf || !isTerminalLeafId(leaf)) {
        return unresolved
      }
      candidate = makePaneKey(tab.entityId, leaf)
    } else {
      continue
    }
    if (scope && scope !== candidate) {
      return unresolved
    }
    scope = candidate
  }
  return { worktreeId, host, scope }
}

// Retained notes survive viewer remounts. Their destination and saved text should too.
const destinations = new WeakMap<NativeChatMediaNote, ReturnType<typeof videoTabDestination>>()
const savedBlocks = new WeakMap<
  NativeChatMediaNote['mark'],
  { path: string; text: string; id: string; noteText: string }
>()

function saveVideoTabToComposer(
  videoTab: VideoTab,
  original: ReturnType<typeof videoTabDestination>,
  notes: readonly NativeChatMediaNote[],
  opener: Element | null
): 'saved' | 'unsaved' | 'picker' {
  const quote = videoNotesText(videoTab.filePath, notes)
  const { worktreeId, host, scope } = videoTabDestination(videoTab)
  const { text, removed } = stripHiddenPromptCharacters(quote)
  const draft = scope ? readNativeChatComposerDraft(scope).text : ''
  if (
    scope &&
    scope === original.scope &&
    host === original.host &&
    worktreeId === original.worktreeId &&
    load.hydrated &&
    !load.gaveUp &&
    !removed &&
    !isSlashCommandDraft(draft)
  ) {
    const held = new Map<string, boolean>()
    const pending = notes.filter((note) => {
      const block = savedBlocks.get(note.mark)
      if (
        !block ||
        block.path !== videoTab.filePath ||
        block.id !== note.id ||
        block.noteText !== note.text
      ) {
        return true
      }
      if (!held.has(block.text)) {
        held.set(block.text, draft.includes(block.text))
      }
      return !held.get(block.text)
    })
    if (pending.length === 0) {
      return 'saved'
    }
    const addition =
      pending.length === notes.length
        ? text
        : stripHiddenPromptCharacters(videoNotesText(videoTab.filePath, pending)).text
    if (!appendToNativeChatComposerDraft(scope, { text: addition })) {
      return 'unsaved'
    }
    const block = { path: videoTab.filePath, text: addition }
    for (const note of pending) {
      savedBlocks.set(note.mark, { ...block, id: note.id, noteText: note.text })
    }
    return 'saved'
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
  return 'picker'
}

export function useVideoTabSave(
  videoTab: VideoTab | undefined,
  notes: readonly NativeChatMediaNote[],
  opener: RefObject<Element | null>,
  t: Translate
): (() => void) | null {
  const [destination] = useState(() => {
    if (!videoTab) {
      return null
    }
    return (notes[0] && destinations.get(notes[0])) ?? videoTabDestination(videoTab)
  })
  // A refresh or rename can remount the tab without going through Close.
  useLayoutEffect(() => {
    if (destination && notes[0]) {
      destinations.set(notes[0], destination)
    }
    videoTab?.onDraft(notes)
  }, [videoTab, notes, destination])
  if (!videoTab || !destination || notes.length === 0) {
    return null
  }
  return () => {
    const result = saveVideoTabToComposer(videoTab, destination, notes, opener.current)
    if (result === 'unsaved') {
      toast.warning(
        t(
          'components.native-chat.composer.draftNotSaved',
          "This draft couldn't be saved yet. Orca keeps trying."
        )
      )
    } else if (result === 'saved') {
      toast.success(t('components.native-chat.notes.savedToDraft', 'Video notes saved to draft'))
    }
  }
}
