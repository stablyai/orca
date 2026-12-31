import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { typedSourceQuery } from '@/lib/workspace/creation/linked-prompt-source'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import type {
  StartPageComposerProps,
  StartPageSourceMenuState
} from '@/lib/workspace/creation/start-page-composer-props'
import type { NativeChatLaunchToolbar } from '../native-chat/composer/native-chat-composer-types'
import { NativeChatAttachButton } from '../native-chat/composer/controls/NativeChatAttachButton'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import { StartPageAddButton } from './StartPageAddButton'

const SourceMenu = lazyWithPreload(
  () => import('./StartPageSourceMenu').then((module) => ({ default: module.StartPageSourceMenu })),
  { reloadKey: 'start-page-source-menu' }
)

/** Finds what a new workspace starts from: a # in the task, or the + button's menu. */
export function useStartPageSourceMenu({
  card,
  source,
  onCleared,
  taskBox,
  box,
  hasTaskBox
}: {
  card: NewWorkspaceComposerCardProps
  /** Null where nothing can be linked, or something is already. */
  source: StartPageComposerProps['source']
  onCleared: (() => void) | undefined
  taskBox: StartPageComposerProps['task']['box']
  box: RefObject<HTMLElement | null>
  /** A plain terminal has no task to name the source in. */
  hasTaskBox: boolean
}): {
  menu: ReactNode
  attach: NativeChatLaunchToolbar['attach']
  toggleAdd: (attach: (() => void) | null) => void
  unlink: () => void
  onCaret: (text: string, caret: number) => void
  onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void
} {
  const t = useTranslate()
  const findsSources = source !== null
  useEffect(() => {
    if (findsSources) {
      void SourceMenu.preload()
    }
  }, [findsSources])
  const menu = source?.menu ?? null
  const setMenu = (next: StartPageSourceMenuState | null): void => source?.onMenuChange(next)
  const caret = useRef({ text: '', at: 0 })
  const dismissedAt = useRef<number | null>(null)
  const typedKey = useRef<((event: KeyboardEvent<HTMLElement>) => boolean) | null>(null)

  const onCaret = useLatestHandler((text: string, at: number): void => {
    const edited = caret.current.text !== text
    caret.current = { text, at }
    const typed = findsSources ? typedSourceQuery(text, at) : null
    if (typed?.from !== dismissedAt.current) {
      dismissedAt.current = null
    }
    const open = menu?.kind === 'typed' ? menu : null
    // A draft that comes back, or a caret that passes an old number, asks for nothing.
    const asks =
      typed !== null &&
      dismissedAt.current === null &&
      (open?.from === typed.from ||
        (edited &&
          Boolean(document.activeElement?.closest('[data-native-chat-prompt-editor]')) &&
          box.current?.contains(document.activeElement)))
    if (typed && asks) {
      if (open?.from !== typed.from || open.to !== at || open.query !== typed.query) {
        setMenu({ kind: 'typed', from: typed.from, to: at, query: typed.query })
      }
    } else if (open) {
      setMenu(null)
    }
  })

  const close = useLatestHandler((): void => {
    if (menu?.kind === 'typed') {
      dismissedAt.current = menu.from
    }
    setMenu(null)
  })

  const pick = useLatestHandler((token: string | null): void => {
    if (hasTaskBox) {
      const { text, at } = caret.current
      const [from, to] = menu?.kind === 'typed' ? [menu.from, menu.to] : [at, at]
      if (token) {
        const lead = from > 0 && !/\s/.test(text[from - 1]) ? ' ' : ''
        taskBox.current?.replaceText?.(from, text[to] === ' ' ? to + 1 : to, `${lead}${token} `)
      } else if (from < to) {
        taskBox.current?.replaceText?.(from, to, '')
      }
    }
    source?.onPick()
    setMenu(null)
    focusOpenStartPage()
  })

  const toggleAdd = useLatestHandler((attach: (() => void) | null): void =>
    setMenu(menu?.kind === 'add' ? null : { kind: 'add', attach })
  )
  const addOpen = menu?.kind === 'add'
  const attach = useCallback<NonNullable<NativeChatLaunchToolbar['attach']>>(
    ({ disabled, onAttach }) =>
      findsSources ? (
        <StartPageAddButton
          label={t('startPage.add', 'Add files, issues and more')}
          open={addOpen}
          onClick={() => toggleAdd(disabled ? null : onAttach)}
        />
      ) : (
        <NativeChatAttachButton disabled={disabled} onAttach={onAttach} />
      ),
    [addOpen, findsSources, t, toggleAdd]
  )

  return {
    menu: menu ? (
      <Suspense fallback={null}>
        <SourceMenu
          key={menu.kind === 'typed' ? `typed:${menu.from}` : menu.kind}
          card={card}
          menu={menu}
          box={box}
          typedKey={typedKey}
          onPick={pick}
          onClose={close}
        />
      </Suspense>
    ) : null,
    attach,
    toggleAdd,
    unlink: useLatestHandler(() => {
      card.onClearSmartNameSelection()
      onCleared?.()
    }),
    onCaret,
    onKeyDownCapture: (event) => {
      if (menu?.kind !== 'typed') {
        return
      }
      // The lazy menu may still be loading when Enter or Escape arrives.
      if (typedKey.current) {
        if (!typedKey.current(event)) {
          return
        }
      } else {
        if (isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        if (event.key === 'Escape') {
          close()
        } else if (event.key !== 'Enter' || event.shiftKey) {
          return
        }
      }
      event.preventDefault()
      event.stopPropagation()
    }
  }
}
