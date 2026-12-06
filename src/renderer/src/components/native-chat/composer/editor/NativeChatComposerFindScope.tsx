import './native-chat-composer-find.css'
import { Extension, type Editor } from '@tiptap/core'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '@/store'
import { createRichMarkdownSearchPlugin } from '../../../editor/rich-markdown/search/rich-markdown-search'
import { RichMarkdownSearchBar } from '../../../editor/rich-markdown/search/RichMarkdownSearchBar'
import { useRichMarkdownSearch } from '../../../editor/rich-markdown/search/useRichMarkdownSearch'
import { mountedEditorView } from './native-chat-mounted-editor-view'

/** In the schema, not registered per mount: the owned editor unmounts its view before effects
 *  clean up, and Tiptap skips unregistering a plugin from an unmounted editor. */
export const NativeChatComposerFind = Extension.create({
  name: 'nativeChatComposerFind',
  addProseMirrorPlugins: () => [createRichMarkdownSearchPlugin()]
})

const FIND_ROOT_SELECTOR = '[data-native-chat-composer-find]'
const findClaims = new WeakMap<Element, () => boolean>()

/** Whether Mod+F from this target searches the message being written rather than the chat:
 *  the box has text, or its find bar is already open. */
export function nativeChatComposerClaimsFind(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  const root = element?.closest(FIND_ROOT_SELECTOR)
  return root ? (findClaims.get(root)?.() ?? false) : false
}

/** Find and replace inside the message box, with the rich Markdown editor's bar and matching. */
export function NativeChatComposerFindScope({
  editor,
  children
}: {
  editor: Editor
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  // The editor element is the box's scroller; its view mounts and unmounts with the composer.
  useLayoutEffect(() => {
    const dom = mountedEditorView(editor)?.dom
    scrollContainerRef.current = dom instanceof HTMLDivElement ? dom : null
  })
  const { searchState, searchActions, openSearch, openReplace } = useRichMarkdownSearch({
    editor,
    rootRef,
    scrollContainerRef,
    hostManaged: true
  })
  const { isSearchOpen } = searchState
  const { closeSearch } = searchActions
  const claimsFind = useLatestHandler(() => isSearchOpen || !editor.isEmpty)

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    findClaims.set(root, claimsFind)
    return () => {
      findClaims.delete(root)
    }
  }, [claimsFind])

  useEffect(() => {
    // As with Find in chat, the web client leaves Mod+F to the browser's own find.
    if (isWebClientLocation()) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      const { target } = event
      if (
        !root ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        !(target instanceof Node) ||
        !root.contains(target)
      ) {
        return
      }
      if (event.key === 'Escape') {
        // An open @ or / picker takes Escape first; the bar closes before Escape can stop the agent.
        const pickerOpen =
          target instanceof HTMLElement &&
          isEditableTarget(target) &&
          target.getAttribute('aria-expanded') === 'true'
        if (isSearchOpen && !pickerOpen) {
          event.preventDefault()
          event.stopPropagation()
          closeSearch()
        }
        return
      }
      const { keybindings } = useAppStore.getState()
      const open = keybindingMatchesAction('chat.find', event, platform, keybindings)
        ? openSearch
        : keybindingMatchesAction('editor.replace', event, platform, keybindings)
          ? openReplace
          : null
      if (!open || !claimsFind()) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      open()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [claimsFind, closeSearch, isSearchOpen, openReplace, openSearch])

  const labels = useMemo(
    () => ({
      find: t('components.native-chat.composer.findInMessage', 'Find in message'),
      replace: t('components.native-chat.composer.replaceInMessage', 'Replace in message'),
      readOnlyReplace: t(
        'components.native-chat.composer.findChipReadOnly',
        "A match inside a chip can't be replaced."
      )
    }),
    [t]
  )

  return (
    <div ref={rootRef} data-native-chat-composer-find="" className="contents">
      <RichMarkdownSearchBar
        className="native-chat-composer-find"
        labels={labels}
        activeMatchIndex={searchState.activeMatchIndex}
        isOpen={isSearchOpen}
        isReplaceMode={searchState.isReplaceMode}
        matchCase={searchState.matchCase}
        matchCount={searchState.matchCount}
        query={searchState.searchQuery}
        replaceQuery={searchState.replaceQuery}
        replaceDisabled={searchState.replaceDisabled}
        searchInputRef={searchState.searchInputRef}
        wholeWord={searchState.wholeWord}
        onClose={closeSearch}
        onMoveToMatch={searchActions.moveToMatch}
        onQueryChange={searchActions.setSearchQuery}
        onReplaceAll={searchActions.replaceAllMatches}
        onReplaceCurrent={searchActions.replaceCurrentMatch}
        onReplaceQueryChange={searchActions.setReplaceQuery}
        onToggleMatchCase={searchActions.toggleMatchCase}
        onToggleReplaceMode={searchActions.toggleReplaceMode}
        onToggleWholeWord={searchActions.toggleWholeWord}
      />
      {children}
    </div>
  )
}
