import { Lightbulb, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatPromptSuggestionKeep,
  nativeChatShowsPromptSuggestions
} from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { appendNativeChatPromptSuggestion } from '../editor/native-chat-prompt-suggestion-accept'
import {
  dismissNativeChatKeptSuggestion,
  takeNativeChatKeptSuggestion,
  useNativeChatKeptSuggestions
} from './native-chat-kept-suggestions'

/** Suggested prompts the empty message box is not showing now, each one press from the draft. */
export function NativeChatKeptSuggestions({
  scopeKey,
  shownInBox,
  inputRef,
  isComposing
}: {
  /** Null while the message box takes something other than a chat message. */
  scopeKey: string | null
  /** The suggestion the empty box already offers, which this row leaves out. */
  shownInBox: string | undefined
  inputRef: React.RefObject<NativeChatComposerInput | null>
  isComposing: () => boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { items } = useNativeChatKeptSuggestions(scopeKey ?? '')
  const shows = useAppStoreKey('settings', nativeChatShowsPromptSuggestions)
  const keep = useAppStoreKey('settings', nativeChatPromptSuggestionKeep)
  const listed = shows
    ? items.filter((item) => item.text !== shownInBox && (keep === 'never' || item.sends < keep))
    : []
  if (scopeKey === null || listed.length === 0) {
    return null
  }
  const insertLabel = t('components.native-chat.promptSuggestion.insert', 'Insert suggestion')
  const dismissLabel = t('components.native-chat.promptSuggestion.dismiss', 'Dismiss suggestion')
  return (
    <ul
      aria-label={t('components.native-chat.promptSuggestion.kept', 'Earlier suggestions')}
      className="mb-1 flex min-w-0 flex-wrap gap-1"
    >
      {listed.map(({ id, text }) => (
        <li
          key={id}
          className="flex min-w-0 flex-[1_1_12em] items-center gap-1 rounded-lg bg-muted/70 py-0.5 pr-0.5 pl-2 text-xs text-muted-foreground"
        >
          <button
            type="button"
            title={text}
            aria-label={`${insertLabel}: ${text}`}
            // The message box keeps its focus and an unfinished word its place.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (appendNativeChatPromptSuggestion(text, inputRef.current, isComposing)) {
                takeNativeChatKeptSuggestion(scopeKey, text)
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-0.5 text-left hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Lightbulb aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{text}</span>
          </button>
          <button
            type="button"
            title={dismissLabel}
            aria-label={`${dismissLabel}: ${text}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              dismissNativeChatKeptSuggestion(scopeKey, id)
              inputRef.current?.focus()
            }}
            className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}
