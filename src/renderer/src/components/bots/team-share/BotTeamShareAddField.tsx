// The Add field of an agent's people list: picks wait in it as chips, and what it finds opens under it.
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { TeamShareSuggestion } from './bot-team-share-people'
import { TeamShareNoMatch, TeamShareSuggestionOption } from './BotTeamShareRows'
import { TeamShareStagedChip } from './BotTeamShareStagedChip'
import type { BotTeamShareList } from './use-bot-team-share-list'

export function TeamShareAddField({
  query,
  onQueryChange,
  suggestions,
  staged,
  onStage,
  onUnstage,
  inputRef
}: Pick<
  BotTeamShareList,
  'query' | 'onQueryChange' | 'suggestions' | 'staged' | 'onStage' | 'onUnstage'
> & {
  inputRef?: React.Ref<HTMLInputElement>
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const [activeIndex, setActiveIndex] = useState(0)
  const open = query.trim() !== '' && suggestions !== null
  const shown = open ? suggestions : []
  const listed = shown.length > 0
  const active = shown.length > 0 ? Math.min(activeIndex, shown.length - 1) : -1
  const optionId = (index: number) => `${listId}-${index}`
  const pick = (suggestion: TeamShareSuggestion | undefined) => {
    if (suggestion) {
      onStage(suggestion)
      setActiveIndex(0)
    }
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeOwnedKeyboardEvent(event)) {
      return
    }
    const last = staged.at(-1)
    if (event.key === 'Backspace' && query === '' && last) {
      event.preventDefault()
      onUnstage(last)
      return
    }
    if (shown.length === 0) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = (active + step + shown.length) % shown.length
      setActiveIndex(next)
      // Focus stays in the field, so the list follows the keyboard pick itself.
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      pick(shown[active])
    }
  }
  return (
    <div className="min-w-0 flex-1">
      {/* A drawn field: the chips sit inside it, so the input is the embedded text run. */}
      <div
        className="scrollbar-sleek flex max-h-24 min-h-9 flex-wrap items-center gap-1 overflow-y-auto rounded-md border border-input px-3 py-1 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault()
            event.currentTarget.querySelector('input')?.focus()
          }
        }}
      >
        {staged.map((suggestion) => (
          <TeamShareStagedChip
            key={suggestion.key}
            suggestion={suggestion}
            onRemove={() => onUnstage(suggestion)}
          />
        ))}
        <Input
          ref={inputRef}
          surface="embedded"
          className="h-7 w-auto min-w-24 flex-1"
          role="combobox"
          aria-expanded={listed}
          aria-controls={listed ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          aria-label={t('bots.teamShare.addLabel', 'Add people')}
          autoComplete="off"
          autoCapitalize="none"
          inputMode="email"
          spellCheck={false}
          placeholder={
            staged.length === 0
              ? t('bots.teamShare.addPlaceholderOrca', 'Email or Orca account')
              : undefined
          }
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open ? (
        <div
          id={listed ? listId : undefined}
          role={listed ? 'listbox' : undefined}
          aria-label={listed ? t('bots.teamShare.suggestions', 'Suggestions') : undefined}
          // Keep focus in the field so picking another address can follow immediately.
          onMouseDown={(event) => event.preventDefault()}
          className="scrollbar-sleek mt-2 max-h-32 overflow-y-auto"
        >
          {listed ? (
            shown.map((suggestion, index) => (
              <TeamShareSuggestionOption
                key={suggestion.key}
                id={optionId(index)}
                suggestion={suggestion}
                active={index === active}
                onPick={() => pick(suggestion)}
                onHover={() => setActiveIndex(index)}
              />
            ))
          ) : (
            <TeamShareNoMatch query={query.trim()} />
          )}
        </div>
      ) : null}
    </div>
  )
}

/** A typed address needs a pick before Share, even when other people are already staged. */
export function TeamShareAction({
  query,
  suggestions,
  staged,
  onStage,
  onShare,
  sharing,
  inputRef,
  compact
}: Pick<BotTeamShareList, 'query' | 'suggestions' | 'staged' | 'onStage'> & {
  onShare: () => void
  sharing: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const picking = query.trim() !== '' || staged.length === 0
  const suggestion = suggestions?.[0]
  return (
    <Button
      type="button"
      variant={compact ? 'outline' : 'default'}
      size={compact ? 'sm' : 'default'}
      disabled={sharing || (picking && !suggestion)}
      onClick={() => {
        if (picking && suggestion) {
          onStage(suggestion)
          inputRef.current?.focus()
        } else if (!picking) {
          onShare()
        }
      }}
    >
      {sharing ? <LoadingSpinner /> : null}
      {picking ? t('bots.sharingPage.add', 'Add') : t('bots.teamShare.shareStaged', 'Share')}
    </Button>
  )
}
