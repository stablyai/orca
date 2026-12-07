import './native-chat-composer-find.css'
import { Extension, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { useEffect, useLayoutEffect, useRef } from 'react'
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
import { Replace, ReplaceAll } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { NativeChatFindBarView } from '../../viewport/find/NativeChatFindBarView'
import { useRichMarkdownSearch } from '../../../editor/rich-markdown/search/useRichMarkdownSearch'
import { RICH_MARKDOWN_SEARCH_FOCUS_ATTRIBUTE } from '../../../editor/rich-markdown/search/useRichMarkdownSearchHighlights'
import { stripNativeChatAddedText } from '../controls/native-chat-hidden-characters'
import { mountedEditorView } from './native-chat-mounted-editor-view'

/** In the schema, not registered per mount: the owned editor unmounts its view before effects
 *  clean up, and Tiptap skips unregistering a plugin from an unmounted editor. */
export const NativeChatComposerFind = Extension.create({
  name: 'nativeChatComposerFind',
  addProseMirrorPlugins: () => [createRichMarkdownSearchPlugin()]
})

const FIND_ROOT_SELECTOR = '[data-native-chat-composer-find]'

/** Text or a chip: a draft of only spaces and line breaks leaves Mod+F to Find in chat. */
function draftHasContent(editor: Editor): boolean {
  const { doc } = editor.state
  return (
    doc
      .textBetween(0, doc.content.size, '\n', (leaf) => (leaf.type.spec.atom ? '\uFFFC' : ''))
      .trim() !== ''
  )
}
const findClaims = new WeakMap<Element, () => boolean>()

/** Whether Mod+F from this target searches the message being written rather than the chat:
 *  the box has text, or its find bar is already open. */
export function nativeChatComposerClaimsFind(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  const root = element?.closest(FIND_ROOT_SELECTOR)
  return root ? (findClaims.get(root)?.() ?? false) : false
}

/** Find and replace inside the message box: Find in chat's bar over the rich Markdown editor's matching. */
export function NativeChatComposerFindScope({
  editor,
  scopeKey,
  disabled,
  children
}: {
  editor: Editor
  scopeKey: string | undefined
  disabled: boolean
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
  const claimsFind = useLatestHandler(() => isSearchOpen || draftHasContent(editor))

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

  const { searchQuery, matchCount, activeMatchIndex, isReplaceMode } = searchState
  const { replaceCurrentDisabled, replaceAllDisabled } = searchState
  const status =
    searchQuery && matchCount === 0
      ? t('components.native-chat.find.noResults', 'No results')
      : `${activeMatchIndex + 1}/${matchCount}`
  const replaceLabel = t('auto.components.editor.RichMarkdownSearchBar.fd97c7e585', 'Replace')
  const replaceAllLabel = t(
    'auto.components.editor.RichMarkdownSearchBar.c2884f5e95',
    'Replace all'
  )
  const toggleReplaceLabel = t(
    'auto.components.editor.RichMarkdownSearchBar.9cdc38be33',
    'Toggle replace'
  )
  const chipReadOnly = t(
    'components.native-chat.composer.findChipReadOnly',
    "A match inside a chip can't be replaced."
  )
  const cannotReplaceCurrent = matchCount === 0 || replaceCurrentDisabled || disabled
  const cannotReplaceAll = matchCount === 0 || replaceAllDisabled || disabled
  // setEditable lands after render, so a replace checks the editor as it is now. Each replace
  // is its own undo step: next to another edit, a deletion would otherwise merge into it.
  const replaceAsUndoStep = (replace: () => void, blocked: boolean): void => {
    if (blocked || !editor.isEditable) {
      return
    }
    const before = editor.state.doc
    editor.view.dispatch(closeHistory(editor.state.tr))
    replace()
    if (editor.state.doc !== before) {
      editor.view.dispatch(closeHistory(editor.state.tr))
    }
  }
  const replaceCurrent = (): void =>
    replaceAsUndoStep(searchActions.replaceCurrentMatch, cannotReplaceCurrent)
  const replaceAll = (): void =>
    replaceAsUndoStep(searchActions.replaceAllMatches, cannotReplaceAll)

  return (
    <div ref={rootRef} data-native-chat-composer-find="" className="contents">
      {isSearchOpen ? (
        // Typing a query reveals the first match, as in the Markdown editor's bar.
        <div {...{ [RICH_MARKDOWN_SEARCH_FOCUS_ATTRIBUTE]: '' }} className="contents">
          <NativeChatFindBarView
            inputRef={searchState.searchInputRef}
            className="mb-1.5 ml-auto w-85 max-w-full"
            label={t('components.native-chat.composer.findInMessage', 'Find in message')}
            query={searchQuery}
            onQueryChange={searchActions.setSearchQuery}
            status={status}
            canStep={matchCount > 0}
            onStep={searchActions.moveToMatch}
            onClose={closeSearch}
            actions={
              <Button
                type="button"
                variant={isReplaceMode ? 'secondary' : 'ghost'}
                size="icon-xs"
                onClick={searchActions.toggleReplaceMode}
                aria-pressed={isReplaceMode}
                className="shrink-0"
                title={toggleReplaceLabel}
                aria-label={toggleReplaceLabel}
              >
                <Replace size={14} />
              </Button>
            }
            below={
              isReplaceMode ? (
                <div className="flex items-center gap-1">
                  <ImeInput
                    type="text"
                    value={searchState.replaceQuery}
                    onChange={(event) =>
                      searchActions.setReplaceQuery(
                        stripNativeChatAddedText(scopeKey, event.target.value)
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        replaceCurrent()
                      }
                    }}
                    placeholder={replaceLabel}
                    aria-label={t(
                      'components.native-chat.composer.replaceInMessage',
                      'Replace in message'
                    )}
                    className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={replaceCurrent}
                    disabled={cannotReplaceCurrent}
                    className="shrink-0"
                    title={replaceCurrentDisabled ? chipReadOnly : replaceLabel}
                    aria-label={replaceLabel}
                  >
                    <Replace size={14} />
                  </Button>
                  {/* The find row's divider before Close, unpainted, so the icons line up. */}
                  <div aria-hidden className="mx-0.5 w-px shrink-0" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={replaceAll}
                    disabled={cannotReplaceAll}
                    className="shrink-0"
                    title={replaceAllDisabled ? chipReadOnly : replaceAllLabel}
                    aria-label={replaceAllLabel}
                  >
                    <ReplaceAll size={14} />
                  </Button>
                </div>
              ) : null
            }
          />
        </div>
      ) : null}
      {children}
    </div>
  )
}
