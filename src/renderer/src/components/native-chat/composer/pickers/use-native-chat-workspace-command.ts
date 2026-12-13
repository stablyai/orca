import {
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  isNativeChatWorkspaceCommand,
  matchWorkspaceCommandTrigger,
  parseBareWorkspaceCommandDraft,
  type NativeChatWorkspaceCommandName
} from '../../../../../../shared/native-chat/input/commands/native-chat-workspace-commands'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { lastMentionedRepoRef } from '../../../../../../shared/bots/bot-workspace-mention-context'
import {
  rankWorkspacePickerRepos,
  rankWorkspacePickerWorktrees,
  type WorkspacePickerRepoItem
} from '../../../../../../shared/bots/bot-workspace-picker-search'
import { NativeChatWorkspacePickerContext } from '../../native-chat-room-context'
import {
  applyNativeChatMention,
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from '../editor/native-chat-composer-input'
import {
  choiceToMentionToken,
  shouldShowNewWorktreeOption,
  type NativeChatWorkspaceCommand,
  type WorkspacePickerChoice
} from './native-chat-workspace-picker-state'

export {
  withNativeChatWorkspaceRows,
  type NativeChatWorkspaceCommand,
  type NativeChatWorkspacePickerState,
  type WorkspacePickerChoice
} from './native-chat-workspace-picker-state'

export function useNativeChatWorkspaceCommand(args: {
  draft: string
  caret: number
  disabled: boolean
  recalledFromHistory: boolean
  autocomplete: { mode: string; dispatchable?: boolean }
  isPickedSkill: (draft: string) => boolean
  completeItem: (item: NativeChatPickerItem) => void
  editor: {
    textareaRef: RefObject<NativeChatComposerInput | null>
    setDraft: (value: string) => void
    setCaret: Dispatch<SetStateAction<number>>
    setActiveSuggestion: Dispatch<SetStateAction<number>>
  }
}): NativeChatWorkspaceCommand {
  const {
    draft,
    caret,
    disabled,
    recalledFromHistory,
    autocomplete,
    isPickedSkill,
    completeItem,
    editor
  } = args
  const { textareaRef, setDraft, setCaret, setActiveSuggestion } = editor
  const config = useContext(NativeChatWorkspacePickerContext)
  const enabled = Boolean(config?.enabled) && !disabled && !recalledFromHistory

  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [moved, setMoved] = useState<{ key: string; index: number } | null>(null)
  const [showAllReposForKey, setShowAllReposForKey] = useState<string | null>(null)

  const trigger = useMemo(
    () => (enabled ? matchWorkspaceCommandTrigger(draft.slice(0, caret)) : null),
    [caret, draft, enabled]
  )

  if (dismissedKey !== null && (!trigger || trigger.triggerKey !== dismissedKey)) {
    setDismissedKey(null)
  }

  const open = trigger !== null && trigger.triggerKey !== dismissedKey
  const activeTrigger = open ? trigger : null
  const showAllRepos = activeTrigger !== null && showAllReposForKey === activeTrigger.triggerKey

  const scopedRepo = useMemo<WorkspacePickerRepoItem | null>(() => {
    if (!activeTrigger || activeTrigger.command !== 'worktree' || !config) {
      return null
    }
    const ref = lastMentionedRepoRef(draft.slice(0, activeTrigger.from))
    if (!ref) {
      return null
    }
    return (
      config.repos.find(
        (repo) => repo.id === ref.repoId && (ref.server === undefined || repo.server === ref.server)
      ) ?? null
    )
  }, [activeTrigger, config, draft])

  const items = useMemo<WorkspacePickerChoice[]>(() => {
    if (!activeTrigger || !config) {
      return []
    }
    if (activeTrigger.command === 'repo') {
      return rankWorkspacePickerRepos(config.repos, activeTrigger.query).map((repo) => ({
        kind: 'repo',
        repo
      }))
    }
    const rankedWorktrees: WorkspacePickerChoice[] = rankWorkspacePickerWorktrees(
      config.worktrees,
      activeTrigger.query,
      {
        scopedRepoId: scopedRepo?.id ?? null,
        scopedServer: scopedRepo?.server,
        showAllRepos
      }
    ).map((worktree) => ({ kind: 'worktree', worktree }))
    if (shouldShowNewWorktreeOption(activeTrigger.query, scopedRepo, showAllRepos)) {
      rankedWorktrees.push({
        kind: 'new-worktree',
        ...(scopedRepo && !showAllRepos ? { repo: scopedRepo } : {})
      })
    }
    return rankedWorktrees
  }, [activeTrigger, config, scopedRepo, showAllRepos])

  const listKey = activeTrigger
    ? `${activeTrigger.triggerKey}\0${activeTrigger.query}\0${showAllRepos ? '1' : '0'}`
    : ''
  const activeIndex =
    moved?.key === listKey && items.length > 0 ? Math.min(moved.index, items.length - 1) : 0
  const setActiveIndex = useCallback(
    (index: number) => {
      if (listKey) {
        setMoved({ key: listKey, index })
      }
    },
    [listKey]
  )

  const toggleShowAllRepos = useCallback(() => {
    if (!activeTrigger) {
      return
    }
    setShowAllReposForKey((current) =>
      current === activeTrigger.triggerKey ? null : activeTrigger.triggerKey
    )
  }, [activeTrigger])

  const dismiss = useCallback(() => {
    if (activeTrigger) {
      setDismissedKey(activeTrigger.triggerKey)
    }
  }, [activeTrigger])

  const choose = useCallback(
    (choice: WorkspacePickerChoice) => {
      if (!activeTrigger) {
        return
      }
      const token = choiceToMentionToken(choice)
      const next = applyNativeChatMention(
        textareaRef.current,
        draft,
        caret,
        '',
        token,
        activeTrigger.from
      )
      setDraft(next.draft)
      setCaret(next.caret)
      setActiveSuggestion(0)
      setDismissedKey(null)
    },
    [activeTrigger, caret, draft, setActiveSuggestion, setCaret, setDraft, textareaRef]
  )

  const onKey = useCallback(
    (event: KeyboardEvent<HTMLElement>): boolean => {
      if (!open || !activeTrigger) {
        return false
      }
      if (event.key === 'ArrowDown' && items.length > 0) {
        event.preventDefault()
        setActiveIndex((activeIndex + 1) % items.length)
        return true
      }
      if (event.key === 'ArrowUp' && items.length > 0) {
        event.preventDefault()
        setActiveIndex((activeIndex - 1 + items.length) % items.length)
        return true
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        event.preventDefault()
        const selected = items[activeIndex] ?? items[0]
        if (selected) {
          choose(selected)
        }
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss()
        return true
      }
      return false
    },
    [activeIndex, activeTrigger, choose, dismiss, items, open, setActiveIndex]
  )

  const matchesDraft = useCallback(
    (value: string) =>
      enabled && !isPickedSkill(value) && parseBareWorkspaceCommandDraft(value) !== null,
    [enabled, isPickedSkill]
  )

  const openPickerForBareCommand = useCallback(
    (command: NativeChatWorkspaceCommandName) => {
      const nextDraft = `/${command} `
      const input = textareaRef.current
      if (input) {
        writeNativeChatComposerText(input, nextDraft, nextDraft.length)
      }
      setDraft(nextDraft)
      setCaret(nextDraft.length)
      setActiveSuggestion(0)
      setDismissedKey(null)
    },
    [setActiveSuggestion, setCaret, setDraft, textareaRef]
  )

  const consume = useCallback(
    (value: string): boolean => {
      if (!enabled || isPickedSkill(value)) {
        return false
      }
      const command = parseBareWorkspaceCommandDraft(value)
      if (!command) {
        return false
      }
      openPickerForBareCommand(command)
      return true
    },
    [enabled, isPickedSkill, openPickerForBareCommand]
  )

  const interceptPick = useCallback(
    <TItem extends NativeChatPickerItem>(pick: (item: TItem) => void) =>
      (item: TItem) => {
        const name = item.kind === 'command' && item.orcaOwned ? item.name : null
        if (enabled && autocomplete.mode === 'slash' && isNativeChatWorkspaceCommand(name)) {
          // Complete `/repo ` or `/worktree ` via the picker helper so existing TipTap pills stay intact.
          setDismissedKey(null)
          completeItem(item)
          return
        }
        pick(item)
      },
    [autocomplete.mode, completeItem, enabled]
  )

  return {
    picker: {
      open,
      command: activeTrigger?.command ?? null,
      query: activeTrigger?.query ?? '',
      triggerKey: activeTrigger?.triggerKey ?? null,
      scopedRepo,
      showAllRepos,
      toggleShowAllRepos,
      items,
      activeIndex,
      setActiveIndex,
      choose,
      dismiss,
      onKey
    },
    matchesDraft,
    consume,
    interceptPick
  }
}
