import { flushSync } from 'react-dom'
import React from 'react'
import { ExternalLink, GitBranch, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorkspaceEmojiPickerButton } from '@/components/workspace-emoji/WorkspaceEmojiPickerButton'
import { isBlockingJiraUrlIntent } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import { isBlockingLinearUrlIntent } from '../../../../../shared/new-workspace/smart-workspace-linear-intent'
import { handleSmartWorkspaceNameKeyDown } from './smart-workspace-name-keyboard'
import { isComposerFieldToFieldFocus } from './smart-workspace-source-popover-focus'
import { cn } from '@/lib/class-names'
import { isSourcePanelOpen } from './source-panel'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { SelectionIcon } from '../source-search/smart-workspace-source-row-content'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

export function renderSmartWorkspaceNameInput(
  controller: SmartWorkspaceNameFieldController,
  t: Translate = translate
): React.JSX.Element {
  const {
    selectedSource,
    setSelectedSourceNode,
    onClearSelectedSource,
    nameInputFocusRing,
    cancelLocalInputFocusFrame,
    localInputFocusFrameRef,
    localInputRef,
    inputId,
    openSelectedSource,
    onPlainEnter,
    ActiveInputIcon,
    showSearchSpinner,
    mode,
    setInputNode,
    value,
    disabled,
    openSourcePopover: openSources,
    setEmojiCursor,
    applyEmojiReplacement,
    completeEmojiShortcode,
    handleInputValueChange,
    jiraSource,
    placeholder,
    jiraStatusId,
    linearStatusId,
    unresolvedLinearUrlIntent,
    handleEmojiPickerOpenChange,
    handleEmojiPickerValueChange
  } = controller
  // Emoji only make sense where the user types a name, not a search query.
  const inPanel = isSourcePanelOpen(controller)
  const showEmojiPickerButton = !inPanel && (mode === 'smart' || mode === 'text')
  // A name kept from the search is a name: editing it must not move the input back to the card.
  const openSourcePopover = controller.startPage?.browsesSources ? () => {} : openSources
  const searching = showSearchSpinner && mode !== 'text'
  const FieldIcon = searching
    ? ActiveInputIcon
    : inPanel
      ? Search
      : controller.startPage
        ? GitBranch
        : ActiveInputIcon

  const clearOnPage = (): void => {
    flushSync(onClearSelectedSource)
    // Unlinking is done with the search too; a kept name has its field to go back to.
    controller.startPage?.onDismiss()
    localInputRef.current?.focus({ preventScroll: true })
  }

  if (selectedSource) {
    return (
      <div
        ref={setSelectedSourceNode}
        data-workspace-source-pill="true"
        tabIndex={0}
        aria-keyshortcuts={selectedSource.url ? 'Alt+Enter Backspace Delete' : 'Backspace Delete'}
        onKeyDown={(event) => {
          if (event.currentTarget !== event.target) {
            return
          }
          if (
            (event.key === 'Backspace' || event.key === 'Delete') &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          ) {
            event.preventDefault()
            if (controller.startPage) {
              clearOnPage()
              return
            }
            onClearSelectedSource()
            cancelLocalInputFocusFrame()
            localInputFocusFrameRef.current = requestAnimationFrame(() => {
              localInputFocusFrameRef.current = null
              localInputRef.current?.focus({ preventScroll: true })
            })
            return
          }
          if (
            event.key === 'Enter' &&
            event.altKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            selectedSource.url
          ) {
            event.preventDefault()
            openSelectedSource()
            return
          }
          if (
            event.key !== 'Enter' ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return
          }
          event.preventDefault()
          onPlainEnter?.()
        }}
        className="flex h-9 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-2.5 text-sm shadow-xs outline-none focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30"
      >
        <SelectionIcon kind={selectedSource.kind} />
        <span className="min-w-0 flex-1 truncate font-medium leading-none text-foreground">
          {selectedSource.label}
        </span>
        {selectedSource.url ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                tabIndex={-1}
                onClick={openSelectedSource}
                className="size-6 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                aria-label={t(
                  'auto.components.new.workspace.SmartWorkspaceNameField.2c69728c2a',
                  'Open link in browser'
                )}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {t(
                'auto.components.new.workspace.SmartWorkspaceNameField.370a1faf67',
                'Open in browser'
              )}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              tabIndex={-1}
              onClick={controller.startPage ? clearOnPage : onClearSelectedSource}
              className="size-6 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
              aria-label={t(
                'auto.components.new.workspace.SmartWorkspaceNameField.7199ff19c7',
                'Clear selected source'
              )}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {t('auto.components.new.workspace.SmartWorkspaceNameField.0c9e668e3a', 'Clear')}
          </TooltipContent>
        </Tooltip>
      </div>
    )
  }

  return (
    <>
      <FieldIcon
        className={cn(
          'pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground',
          searching && 'animate-spin'
        )}
      />
      <Input
        id={inputId}
        ref={setInputNode}
        data-workspace-name-input="true"
        value={value}
        focusFeedback={nameInputFocusRing.focusFeedback}
        onPointerDown={() => {
          nameInputFocusRing.onPointerDown()
          openSourcePopover()
        }}
        onClick={(event) => setEmojiCursor(event.currentTarget.selectionStart)}
        onChange={(event) => {
          const nextValue = event.target.value
          const nextCursor = event.target.selectionStart
          const completedEmoji = completeEmojiShortcode(nextValue, nextCursor)
          if (completedEmoji) {
            applyEmojiReplacement(completedEmoji)
            return
          }
          // A pending emoji caret frame would otherwise yank the caret back mid-typing.
          cancelLocalInputFocusFrame()
          handleInputValueChange(nextValue)
          setEmojiCursor(nextCursor)
          openSourcePopover()
        }}
        onPaste={(event) => {
          // Pasted issue URLs replace naming intent instead of extending a name fragment.
          const pasted = event.clipboardData.getData('text')
          if (
            !pasted ||
            (!isBlockingJiraUrlIntent(mode, pasted) && !isBlockingLinearUrlIntent(mode, pasted))
          ) {
            return
          }
          event.preventDefault()
          handleInputValueChange(pasted, true)
          openSourcePopover()
        }}
        onFocus={(event) => {
          nameInputFocusRing.onFocus()
          // Open results only for field-to-field moves; keep dialog autofocus suppressed.
          setEmojiCursor(event.currentTarget.selectionStart)
          if (isComposerFieldToFieldFocus(event)) {
            openSourcePopover()
          }
        }}
        onBlur={nameInputFocusRing.onBlur}
        onKeyDown={(event) => handleSmartWorkspaceNameKeyDown(event, controller)}
        placeholder={controller.startPage ? undefined : placeholder}
        aria-label={inPanel ? placeholder : undefined}
        aria-placeholder={controller.startPage ? placeholder : undefined}
        disabled={disabled}
        aria-busy={(jiraSource.intent && jiraSource.loading) || unresolvedLinearUrlIntent}
        aria-describedby={
          jiraSource.intent ? jiraStatusId : unresolvedLinearUrlIntent ? linearStatusId : undefined
        }
        adornment={showEmojiPickerButton ? 'trailing' : 'none'}
        className={cn(
          'h-9 bg-background pl-8 text-sm',
          inPanel &&
            'border-transparent bg-transparent text-[13px] shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent'
        )}
      />
      {controller.startPage && value === '' ? (
        // A focused input cuts its own placeholder mid-letter, and the page opens focused here.
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-0 right-8.25 left-8.25 flex items-center text-[13px] text-muted-foreground',
            disabled && 'opacity-50'
          )}
        >
          <span className="truncate">{placeholder}</span>
        </span>
      ) : null}
      {showEmojiPickerButton && !(controller.startPage && disabled) ? (
        <WorkspaceEmojiPickerButton
          className={cn(
            'absolute top-1/2 right-1.5 -translate-y-1/2',
            // The page's quiet first line shows it once the line is in use.
            controller.startPage &&
              'can-hover:opacity-0 group-focus-within/name:opacity-100 group-hover/name:opacity-100 data-[state=open]:opacity-100'
          )}
          disabled={disabled}
          skipTabStop
          inputRef={localInputRef}
          onOpenChange={handleEmojiPickerOpenChange}
          onValueChange={handleEmojiPickerValueChange}
        />
      ) : null}
    </>
  )
}
