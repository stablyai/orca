import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react'
import { CircleDot, GitPullRequest } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { getTaskPageGitHubWorkItemStateLabel } from '@/components/task-page/github/listing/task-page-github-work-item-status'
import { Button } from '@/components/ui/button'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  githubReferenceQuery,
  githubReferenceToken
} from '../../../../../../shared/native-chat/input/composer/native-chat-github-reference'
import {
  applyNativeChatMention,
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from '../editor/native-chat-composer-input'
import {
  searchNativeChatReferences,
  type ReferenceSearchResult,
  type ReferenceItem
} from './native-chat-reference-search'
import {
  deferredPickerEscapes,
  useNativeChatPickerDismissal
} from './use-native-chat-picker-dismissal'
import { PickerListbox, PickerOptionButton, PickerStatus } from './NativeChatPickerParts'

const EMPTY_ITEMS: ReferenceItem[] = []

export function useNativeChatReferencePicker({
  draft,
  caret,
  scopeKey,
  inputRef,
  repo,
  enabled,
  isComposing,
  onChange
}: {
  draft: string
  caret: number
  scopeKey: string
  inputRef: RefObject<NativeChatComposerInput | null>
  repo?: Repo
  enabled: boolean
  isComposing: () => boolean
  onChange: (input: NativeChatComposerInput) => void
}) {
  const t = useTranslate()
  const [selectionEmpty, setSelectionEmpty] = useState(true)
  const { dismissed, dismiss } = useNativeChatPickerDismissal(scopeKey, inputRef)
  const trigger = enabled && selectionEmpty ? githubReferenceQuery(draft, caret) : null
  const from = trigger?.from
  const query = trigger?.query ?? ''
  const triggerKey = `#:${from}`
  const open =
    from !== undefined && !(dismissed?.context === scopeKey && dismissed.triggerKey === triggerKey)
  const [active, setActive] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const id = useId()
  const activeRef = useRef<HTMLButtonElement | null>(null)
  const pickedWithEnter = useRef(false)
  const revision = useAppStore((s) => (open ? s.workItemsInvalidationNonce : 0))
  const request = useMemo(
    () =>
      open && repo && repo.kind !== 'folder'
        ? { repo, query, scopeKey, from, attempt, revision }
        : null,
    [open, repo, query, scopeKey, from, attempt, revision]
  )
  const [result, setResult] = useState<
    (ReferenceSearchResult & { request: typeof request }) | null
  >(null)
  const current = request && result?.request === request ? result : null
  const items = current?.items ?? EMPTY_ITEMS
  const status = !request ? 'no-repo' : (current?.status ?? 'loading')
  const retryable = status === 'error' || status === 'auth' || status === 'unreachable'

  useEffect(() => {
    setActive(0)
    if (!request) {
      return
    }
    const controller = new AbortController()
    const publish = (response?: ReferenceSearchResult) => {
      if (!controller.signal.aborted) {
        setResult({ ...(response ?? { status: 'error', items: [] }), request })
      }
    }
    const timer = setTimeout(() => {
      void searchNativeChatReferences(request.repo, request.query, controller.signal).then(
        publish,
        () => publish()
      )
    }, 250)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [request])
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [active, items])

  const choose = (item: ReferenceItem) => {
    const input = inputRef.current
    if (!input || input.disabled || isComposing() || from === undefined) {
      return
    }
    const current = githubReferenceQuery(input.value, input.selectionStart ?? 0)
    if (
      input.selectionStart !== input.selectionEnd ||
      input.value !== draft ||
      current?.from !== from ||
      current.query !== query
    ) {
      return
    }
    const inserted = applyNativeChatMention(
      input,
      draft,
      caret,
      '',
      githubReferenceToken(item.url),
      from
    )
    if (!input.insertMention) {
      writeNativeChatComposerText(input, inserted.draft, inserted.caret)
    }
    onChange(input)
    input.focus()
  }
  const handleKey = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (!event.repeat) {
      pickedWithEnter.current = false
    }
    if (event.key === 'Enter' && event.repeat && pickedWithEnter.current) {
      event.preventDefault()
      return true
    }
    if (
      !open ||
      isComposing() ||
      event.nativeEvent.isComposing ||
      (event.defaultPrevented && !deferredPickerEscapes.delete(event.nativeEvent))
    ) {
      return false
    }
    if (event.key === 'Escape') {
      dismiss(triggerKey)
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
      const item = items[active] ?? items[0]
      if (!item && status !== 'loading') {
        return false
      }
      pickedWithEnter.current = event.key === 'Enter'
      if (item) {
        choose(item)
      }
    } else if (
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
      items.length &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => (index + step + items.length) % items.length)
    } else {
      return false
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  const statusText = () => {
    switch (status) {
      case 'loading':
        return t('components.native-chat.composer.githubReferenceSearching', 'Searching GitHub…')
      case 'empty':
        return t(
          'components.native-chat.composer.githubReferenceEmpty',
          'No issues or pull requests found.'
        )
      case 'no-repo':
        return t(
          'components.native-chat.composer.githubReferenceNoRepo',
          'No GitHub repository is connected to this workspace.'
        )
      case 'unreachable':
        return t(
          'components.native-chat.composer.githubReferenceUnreachable',
          'Couldn’t reach the workspace host. Reconnect and retry.'
        )
      case 'auth':
        return t(
          'components.native-chat.composer.githubReferenceSignIn',
          'Sign in to the GitHub account used by this workspace, then retry.'
        )
      case 'error':
        return t(
          'components.native-chat.composer.githubReferenceLookupError',
          'GitHub lookup failed. Check your connection and repository access, then retry.'
        )
      case 'ready':
        return null
    }
  }
  return {
    open,
    id,
    activeId: items[active] ? `${id}-option-${active}` : undefined,
    select: (input: NativeChatComposerInput) => {
      setSelectionEmpty(input.selectionStart === input.selectionEnd)
    },
    handleKey,
    menu: open ? (
      <PickerListbox id={id}>
        {status !== 'ready' ? (
          <PickerStatus busy={status === 'loading'}>{statusText()}</PickerStatus>
        ) : null}
        {retryable ? (
          <Button
            variant="ghost-inset"
            size="xs"
            type="button"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t('common.retry', 'Retry')}
          </Button>
        ) : null}
        {items.map((item, index) => (
          <PickerOptionButton
            key={item.url}
            id={`${id}-option-${index}`}
            selected={active === index}
            activeItemRef={activeRef}
            onChoose={() => choose(item)}
            onHover={() => setActive(index)}
            title={item.url}
          >
            {item.type === 'pr' ? (
              <GitPullRequest className="size-4 shrink-0" />
            ) : (
              <CircleDot className="size-4 shrink-0" />
            )}
            <span className="shrink-0">
              {item.type === 'pr'
                ? t('worktreeJumpPalette.matchLabel.pr', 'PR')
                : t('worktreeJumpPalette.matchLabel.issue', 'Issue')}{' '}
              #{item.number}
            </span>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            <span className="text-xs text-muted-foreground">
              {getTaskPageGitHubWorkItemStateLabel(item, t)}
            </span>
          </PickerOptionButton>
        ))}
      </PickerListbox>
    ) : null
  }
}
