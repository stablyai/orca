import { useGitHubTextareaImages } from '@/components/github/use-github-textarea-images'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { replaceTextareaText } from '@/lib/text-input/replace-textarea-text'
import { useTranslate } from '@/i18n/use-translate'
import React, { useCallback, useId, useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { filterGitHubMentionOptions } from '@/components/github/github-mention-option-filter'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import type { MentionOption, MentionQuery } from '../page-types'
import { findMentionQuery, insertMentionLogin } from './query'

export function MentionTextarea({
  fieldProps,
  value: body,
  onValueChange: setBody,
  onKeyDown,
  placeholder,
  rows,
  className,
  wrapperClassName,
  mentionOptions,
  mentionError,
  textareaRef,
  imageUpload
}: {
  fieldProps?: Pick<React.AriaAttributes, 'aria-invalid' | 'aria-describedby'>
  imageUpload?: GitHubImageIntake
  value: string
  onValueChange: (value: string) => void
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
  placeholder: string
  rows: number
  className?: string
  wrapperClassName?: string
  mentionError?: string | null
  mentionOptions: MentionOption[]
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const images = useGitHubTextareaImages(textareaRef, body, setBody, {
    ...imageUpload,
    enabled: imageUpload?.enabled !== false
  })
  const value = images.value
  const onValueChange = images.change
  const listboxId = useId()
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const suggestions = useMemo(
    () => (mentionQuery ? filterGitHubMentionOptions(mentionOptions, mentionQuery.query) : []),
    [mentionOptions, mentionQuery]
  )
  const showSuggestions = mentionQuery !== null && (suggestions.length > 0 || Boolean(mentionError))

  const syncMentionQuery = useCallback((textarea: HTMLTextAreaElement): void => {
    const nextQuery = findMentionQuery(textarea.value, textarea.selectionStart)
    setMentionQuery(nextQuery)
    setActiveIndex(0)
  }, [])

  const insertMention = useCallback(
    (option: MentionOption): void => {
      const textarea = textareaRef.current
      // The box writes every line break as \n, while a text from GitHub can hold \r\n.
      const text = textarea?.value ?? value
      const caret = textarea?.selectionStart ?? text.length
      const query = textarea ? findMentionQuery(text, caret) : mentionQuery
      if (!query) {
        return
      }
      const next = insertMentionLogin(text, caret, query, option.login, mentionOptions)
      // Letters the login starts with stay as typed, so Undo leaves the caret after them.
      const start = option.login.startsWith(query.query) ? caret : query.atIndex
      const end = next.caret + text.length - next.value.length
      if (!textarea || !replaceTextareaText(textarea, next.value, start, end)) {
        onValueChange(next.value)
      }
      setMentionQuery(null)
      requestAnimationFrame(() => {
        textarea?.focus()
        textarea?.setSelectionRange(next.caret, next.caret)
      })
    },
    [mentionOptions, mentionQuery, onValueChange, textareaRef, value]
  )

  return (
    <div className={cn('relative min-w-0 flex-1', wrapperClassName)}>
      {showSuggestions && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={t('auto.components.ui.command.suggestions', 'Suggestions')}
          className="absolute right-0 bottom-[calc(100%+6px)] left-0 z-50 max-h-64 overflow-y-auto rounded-md border border-border/70 bg-popover p-1 text-popover-foreground shadow-lg scrollbar-sleek"
        >
          {mentionError && (
            <div className="px-2 py-1.5 text-[12px] text-destructive wrap-anywhere">
              {mentionError}
            </div>
          )}
          {suggestions.map((option, index) => (
            <button
              key={option.login}
              id={`${listboxId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              type="button"
              onMouseDown={(event) => {
                event.preventDefault()
                // Ends an open IME word; else the next typed letters replace part of the login.
                textareaRef.current?.blur()
                insertMention(option)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px]',
                index === activeIndex && 'bg-accent text-accent-foreground'
              )}
            >
              <GitHubUserAvatar
                login={option.login}
                name={option.name}
                avatarUrl={option.avatarUrl}
                className="size-5"
              />
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span className="shrink-0 font-medium">@{option.login}</span>
                {option.name && (
                  <>
                    <span className="shrink-0 text-muted-foreground">|</span>
                    <span className="truncate text-muted-foreground">{option.name}</span>
                  </>
                )}
                <span className="shrink-0 text-muted-foreground">|</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{option.source}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <ImeTextarea
        {...fieldProps}
        ref={images.attachDrop}
        onPaste={images.onPaste}
        onBeforeInput={images.onBeforeInput}
        role="combobox"
        aria-expanded={showSuggestions}
        aria-controls={showSuggestions ? listboxId : undefined}
        aria-activedescendant={
          showSuggestions && suggestions.length > 0 ? `${listboxId}-${activeIndex}` : undefined
        }
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value)
          syncMentionQuery(event.currentTarget)
        }}
        onClick={(event) => syncMentionQuery(event.currentTarget)}
        onKeyUp={(event) => {
          // Releasing the submit shortcut must not reopen the list it closed.
          const releasesModifier = event.key === 'Meta' || event.key === 'Control'
          if (
            !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key) &&
            !(releasesModifier && mentionQuery === null)
          ) {
            syncMentionQuery(event.currentTarget)
          }
        }}
        onBlur={() => setMentionQuery(null)}
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            setMentionQuery(null)
            onKeyDown?.(event)
            return
          }
          if (showSuggestions && (suggestions.length > 0 || event.key === 'Escape')) {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActiveIndex((current) => (current + 1) % suggestions.length)
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActiveIndex((current) => (current - 1 + suggestions.length) % suggestions.length)
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              insertMention(suggestions[activeIndex] ?? suggestions[0])
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setMentionQuery(null)
              return
            }
          }
          onKeyDown?.(event)
        }}
        placeholder={placeholder}
        rows={rows}
        className={cn(
          'aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive',
          className
        )}
      />
    </div>
  )
}
