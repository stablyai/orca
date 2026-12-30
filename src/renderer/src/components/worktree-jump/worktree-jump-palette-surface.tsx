import { handlePaletteButtonKeyDown } from '@/components/cmd-j/palette-button-keydown'
import { ShortcutKeyCombo } from '../ui/ShortcutKeyCombo'
import { WorktreeJumpPaletteTaskSearchStatus } from './tasks/worktree-jump-palette-task-search-status'
import { useRef } from 'react'
import { flushSync } from 'react-dom'
import type React from 'react'
import { X } from 'lucide-react'
import { CommandDialog, CommandEmpty, CommandInput } from '@/components/ui/command'
import { TooltipProvider } from '@/components/ui/tooltip'
import PaletteFilterMenu, {
  type PaletteFilterMenuHandle
} from '@/components/cmd-j/PaletteFilterMenu'
import PaletteFilterChips from '@/components/cmd-j/PaletteFilterChips'
import { PaletteLiveStatusProvider } from '@/components/cmd-j/palette-live-status'
import { getPaletteFilterSelectionCount } from '@/components/cmd-j/palette-filter'
import { hasPaletteFilterChoices } from '@/components/cmd-j/palette-filter-options'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { usePalettePendingEnter } from './selection/use-palette-pending-enter'
import { WorkspaceEmojiSuggestionPopover } from '@/components/workspace-emoji/WorkspaceEmojiSuggestionPopover'
import type { WorktreeJumpPaletteController } from './use-worktree-jump-palette-controller'
import { PaletteList, WorktreeJumpPaletteEntry } from './rows/worktree-jump-palette-entry'
import { WorktreeJumpPaletteLoadingSkeleton } from './rows/worktree-jump-palette-loading-skeleton'
import { usePaletteKeyboardSelectionReveal } from './selection/use-palette-keyboard-selection-reveal'
import { FooterKeyHint } from '@/components/ui/footer-key-hint'
import { PaletteRetryButton, PaletteState } from './rows/worktree-jump-palette-row-content'
import {
  getWorktreeJumpPaletteEmptyState,
  getWorktreeJumpPaletteResultCount
} from './results/worktree-jump-palette-empty-state'

const RESULT_KEYS = new Set(['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'])

export function WorktreeJumpPaletteSurface({
  controller,
  revealResultsNow
}: {
  controller: WorktreeJumpPaletteController
  revealResultsNow: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const filterMenuRef = useRef<PaletteFilterMenuHandle>(null)
  const { resultsReady, settingsStatus, visible, includesSettings } = controller
  // React Compiler skips the whole component if `controller.<ref>` is passed to `ref` directly.
  const { inputRef, listRef, setDialogElementFromNode } = controller
  const pendingEnter = usePalettePendingEnter(controller)
  const handleFilterChange = (filter: typeof controller.filter): void => {
    pendingEnter.cancel()
    controller.setFilter(filter)
  }
  const keyboardSelectionReveal = usePaletteKeyboardSelectionReveal(controller, pendingEnter.cancel)
  const modKey = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'
  const emptyState = getWorktreeJumpPaletteEmptyState(controller, t)
  const resultCount = getWorktreeJumpPaletteResultCount(controller)
  const noLocalResults =
    !controller.showCreateAction &&
    controller.listEntries.every((entry) => entry.type === 'section-header')
  const showLoadingSkeleton = !resultsReady || (controller.isLoading && noLocalResults)
  // Task sources may still answer: say so now instead of implying nothing matched.
  const awaitingTaskResults = resultCount === 0 && controller.taskSearchPending
  const awaitingChats = resultCount === 0 && controller.messageSearch.searching
  const { scoped, botsEnabled } = controller.botScope
  const scopeHintId = 'worktree-jump-palette-bot-scope-hint'
  const placeholder = scoped
    ? t('bots.palette.scopedPlaceholder', 'Search bots...')
    : t('auto.components.WorktreeJumpPalette.4ee378034d', 'Jump to...')
  const paletteDialog = (
    <CommandDialog
      open={controller.visible}
      onOpenChange={controller.handleOpenChange}
      shouldFilter={false}
      onOpenAutoFocus={controller.handleOpenAutoFocus}
      onCloseAutoFocus={controller.handleCloseAutoFocus}
      title={t('auto.components.WorktreeJumpPalette.4ee378034d', 'Jump to...')}
      description={
        botsEnabled
          ? t(
              'bots.palette.description',
              'Search bots, chats, terminals, workspaces, tasks, settings, and actions'
            )
          : t(
              'auto.components.WorktreeJumpPalette.2770f02910',
              'Search chats, terminals, workspaces, tasks, settings, and actions'
            )
      }
      surface="palette"
      contentClassName="@container/palette top-[min(10%,4rem)] w-[900px] max-w-[96vw] max-h-[min(90vh,calc(100vh-1.5rem))] overflow-hidden"
      commandProps={{
        loop: true,
        inert: !visible,
        value: visible ? keyboardSelectionReveal.value : undefined,
        onValueChange: keyboardSelectionReveal.onValueChange,
        className:
          'jump-palette-command bg-transparent [&_[cmdk-item]]:px-3 [&_[cmdk-item]]:py-2.5',
        onBlur: keyboardSelectionReveal.onBlur,
        onKeyDown: (event) => {
          if (
            event.defaultPrevented ||
            isImeCompositionKeyDown(event) ||
            (event.target !== event.currentTarget &&
              event.target !== inputRef.current &&
              event.target !== listRef.current)
          ) {
            return
          }
          pendingEnter.onKeyDown(event, showLoadingSkeleton)
          if (!event.defaultPrevented) {
            keyboardSelectionReveal.onKeyDown(event)
          }
        },
        onKeyDownCapture: (event: React.KeyboardEvent) => {
          if (visible && isImeCompositionKeyDown(event)) {
            return
          }
          if (!visible || (event.key === 'Enter' && event.repeat)) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          if (event.key === 'Escape') {
            pendingEnter.cancel()
          }
          keyboardSelectionReveal.onKeyDownCapture(event)
          // Ctrl/Cmd chords include cmdk's Ctrl+N/J/P/K list navigation.
          if (!resultsReady && (RESULT_KEYS.has(event.key) || event.ctrlKey || event.metaKey)) {
            flushSync(revealResultsNow)
          }
        }
      }}
    >
      <CommandInput
        ref={inputRef}
        variant="palette"
        placeholder={placeholder}
        truncatePlaceholder
        aria-label={scoped ? t('bots.palette.scopedLabel', 'Search bots') : placeholder}
        aria-describedby={botsEnabled && !scoped ? scopeHintId : undefined}
        value={controller.query}
        onCompositionStart={pendingEnter.cancel}
        onValueChange={(value) => {
          pendingEnter.cancel()
          controller.emojiInput.handleValueChange(value)
        }}
        onClick={(event) => controller.emojiInput.syncCursor(event.currentTarget)}
        onSelect={(event) => controller.emojiInput.syncCursor(event.currentTarget)}
        onKeyDown={(event) => {
          if (controller.emojiInput.handleKeyDown(event)) {
            return
          }
          if (
            event.key === 'Tab' &&
            !event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing &&
            filterMenuRef.current?.open()
          ) {
            event.preventDefault()
          }
        }}
        wrapperClassName="ml-3 mr-[calc(12px+var(--palette-scrollbar-gutter,0px))] mt-3"
        className="h-12 min-w-0 flex-1"
        leading={
          scoped ? (
            <button
              type="button"
              // Backspace is the keyboard path; Tab doesn't stop here.
              tabIndex={-1}
              onKeyDown={handlePaletteButtonKeyDown}
              aria-label={t('bots.palette.chipLabel', 'Bots, show everything')}
              className="mr-2 inline-flex shrink-0 items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-[12px] font-medium text-foreground hover:bg-accent/80"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => controller.botScope.leaveBotScope('')}
            >
              {t('bots.palette.chip', 'Bots')}
              <X className="size-3 text-muted-foreground" aria-hidden="true" />
            </button>
          ) : null
        }
        trailing={
          <div ref={setDialogElementFromNode} className="shrink-0">
            <PaletteFilterMenu
              key={controller.openingKey}
              ref={filterMenuRef}
              model={controller.filterModel}
              filter={controller.filter}
              onFilterChange={handleFilterChange}
              onRequestInputFocus={controller.focusPaletteInput}
              portalContainer={controller.dialogElement}
              pausedReason={
                scoped
                  ? t('bots.palette.filtersPaused', 'Filters apply to workspaces, not bots')
                  : null
              }
            />
          </div>
        }
      />
      <WorkspaceEmojiSuggestionPopover
        anchorRef={inputRef}
        open={controller.emojiInput.open}
        commandValue={controller.emojiInput.commandValue}
        heading={t('auto.components.new.workspace.SmartWorkspaceNameField.emoji', 'Emoji')}
        suggestions={controller.emojiInput.suggestions}
        onCommandValueChange={controller.emojiInput.onCommandValueChange}
        onSelect={controller.emojiInput.selectSuggestion}
        onOpenChange={(open) => !open && controller.emojiInput.close()}
        portalContainer={controller.dialogElement}
        side="bottom"
        contentClassName="w-80"
      />
      {botsEnabled && !scoped ? (
        <span id={scopeHintId} className="sr-only">
          {t('bots.palette.scopeHint', 'Type @ to show only bots')}
        </span>
      ) : null}
      {/* Paused while showing only bots, so nothing here can edit a filter that isn't applied. */}
      {scoped ? null : (
        <PaletteFilterChips
          model={controller.filterModel}
          filter={controller.filter}
          onFilterChange={(filter) => {
            handleFilterChange(filter)
            controller.focusPaletteInput()
          }}
        />
      )}
      <PaletteList
        visible={visible}
        ref={listRef}
        aria-busy={showLoadingSkeleton || undefined}
        onPointerMoveCapture={keyboardSelectionReveal.onPointerSelection}
        onPointerDownCapture={keyboardSelectionReveal.onPointerSelection}
        onClickCapture={keyboardSelectionReveal.onPointerSelection}
        className="h-[min(calc(var(--cmdk-list-height,388px)+18px),600px,calc(100vh-14rem))] max-h-[min(600px,calc(100vh-14rem))]"
      >
        {/* The opening frame paints input + skeleton; results glide in once ready. */}
        {showLoadingSkeleton ? (
          <WorktreeJumpPaletteLoadingSkeleton />
        ) : noLocalResults && (awaitingTaskResults || awaitingChats) ? null : noLocalResults ? (
          <CommandEmpty className="py-0">
            <PaletteState title={emptyState.title} subtitle={emptyState.subtitle} />
          </CommandEmpty>
        ) : (
          <>
            {controller.botScopeNote ? (
              <div className="mx-0.5 mt-2 px-3 py-1.5 text-[12px] text-muted-foreground">
                {controller.botScopeNote}
              </div>
            ) : null}
            {controller.listEntries.map((entry, index) => (
              <WorktreeJumpPaletteEntry
                key={controller.listEntryRenderKeys[index] ?? entry.id}
                entry={entry}
                renderKey={controller.listEntryRenderKeys[index] ?? entry.id}
                controller={controller}
              />
            ))}
          </>
        )}
        {!showLoadingSkeleton && (
          <WorktreeJumpPaletteTaskSearchStatus
            loading={controller.taskSearchLoading || awaitingTaskResults}
            searchingChats={awaitingChats}
            failures={controller.taskSearchFailures}
            wslRefusals={controller.taskSearchWslRefusals}
            onRetry={() => {
              controller.retryTaskSearch()
              controller.focusPaletteInput()
            }}
          />
        )}
      </PaletteList>
      {includesSettings && (settingsStatus === 'slow' || settingsStatus === 'retrying') ? (
        <div className="mx-6 mb-2 text-xs text-muted-foreground" role="status">
          {t('onboarding.language.loadingSettings', 'Loading settings…')}
        </div>
      ) : null}
      {includesSettings && controller.settingsUnavailable ? (
        <div
          className="mx-6 mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground"
          role="status"
        >
          {settingsStatus === 'timed-out'
            ? t('worktreeJumpPalette.settingsSearchTimedOut', 'Settings search timed out')
            : t('worktreeJumpPalette.settingsSearchFailed', 'Settings could not be searched')}
          <PaletteRetryButton
            source={settingsStatus === 'timed-out' ? 'wait' : 'settings'}
            onRetry={() => {
              controller.setSettingsState('retrying')
              controller.focusPaletteInput()
            }}
          />
        </div>
      ) : null}
      {/* 25px padding + 1px dialog border + list scrollbar gutter = unified right inset with Filter and rows. */}
      <div
        data-slot="palette-footer"
        className="flex items-center justify-end border-t border-border/60 py-2.5 pl-[25px] pr-[calc(25px+var(--palette-scrollbar-gutter,0px))] text-[10px] text-muted-foreground/82"
      >
        {controller.messageSearch.slow && !awaitingChats ? (
          // It gets the room the keys leave, and wraps out of sight where that is too little.
          <div className="hidden h-[1lh] min-w-0 flex-1 flex-wrap overflow-hidden before:h-full before:content-[''] @[480px]/palette:flex">
            <span role="status" className="shrink-0 whitespace-nowrap pr-3">
              {t('worktreeJumpPalette.messageSearchSlow', 'Searching messages…')}
            </span>
          </div>
        ) : null}
        {/* Wraps on narrow windows and long translations instead of clipping its first keys. */}
        <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
          {pendingEnter.selectedTask ? (
            <span
              data-slot="palette-footer-create-hint"
              className="hidden items-center gap-[3px] whitespace-nowrap @[441px]/palette:inline-flex"
            >
              <ShortcutKeyCombo keys={[modKey, 'Enter']} size="compact" />
              <span>{t('worktreeJumpPalette.taskCreate', 'Create workspace')}</span>
            </span>
          ) : null}
          <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
            <FooterKeyHint compact>
              {t('auto.components.WorktreeJumpPalette.f65d992a11', 'Enter')}
            </FooterKeyHint>
            <span>{t('auto.components.WorktreeJumpPalette.45def60329', 'Open')}</span>
          </span>
          <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
            <FooterKeyHint compact>
              {t('auto.components.WorktreeJumpPalette.66b5a67bee', 'Esc')}
            </FooterKeyHint>
            <span>{t('auto.components.WorktreeJumpPalette.75499e01d9', 'Close')}</span>
          </span>
          <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
            <FooterKeyHint compact>↑↓</FooterKeyHint>
            <span>{t('auto.components.WorktreeJumpPalette.ac037cfac2', 'Move')}</span>
          </span>
          {scoped ? (
            <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
              <FooterKeyHint compact>⌫</FooterKeyHint>
              <span>{t('bots.palette.showEverything', 'Show everything')}</span>
            </span>
          ) : (
            <>
              {hasPaletteFilterChoices(controller.filterModel) ? (
                <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
                  <FooterKeyHint compact>
                    {t('worktreeJumpPalette.filter.tabKey', 'Tab')}
                  </FooterKeyHint>
                  <span>{t('worktreeJumpPalette.filter.label', 'Filter')}</span>
                </span>
              ) : null}
              {botsEnabled ? (
                <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
                  <FooterKeyHint compact>@</FooterKeyHint>
                  <span>{t('bots.palette.footerBots', 'Bots')}</span>
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>
      <div aria-live="polite" className="sr-only">
        {showLoadingSkeleton ? (
          t('worktreeJumpPalette.loadingResults', 'Loading search results')
        ) : (
          <>
            {scoped
              ? t('bots.palette.scopedStatus', 'Showing only bots. {{count}} results found.', {
                  count: controller.selectableItems.filter((item) => item.type === 'extra').length,
                  defaultValue_one: 'Showing only bots. {{count}} result found.'
                })
              : null}
            {!scoped && controller.filterActive
              ? `${t('worktreeJumpPalette.filter.ariaActiveCount', 'Filter: {{count}} active.', {
                  count: getPaletteFilterSelectionCount(controller.filter),
                  defaultValue_one: 'Filter: {{count}} active.'
                })} `
              : ''}
            {/* The task status row announces the search while results may still come. */}
            {scoped || awaitingTaskResults || awaitingChats
              ? null
              : controller.deferredQuery.trim()
                ? t(
                    'auto.components.WorktreeJumpPalette.resultsFound',
                    '{{count}} results found.',
                    {
                      count: resultCount,
                      defaultValue_one: '{{count}} result found.'
                    }
                  )
                : t(
                    'auto.components.WorktreeJumpPalette.itemsAvailable',
                    '{{count}} items available.',
                    {
                      count: resultCount,
                      defaultValue_one: '{{count}} item available.'
                    }
                  )}
            {controller.showCreateAction
              ? ` ${t('auto.components.WorktreeJumpPalette.createActionAvailable', 'Create worktree action available.')}`
              : ''}
          </>
        )}
      </div>
    </CommandDialog>
  )

  return (
    <TooltipProvider>
      <PaletteLiveStatusProvider active={controller.paletteStatusInputsActive}>
        {paletteDialog}
      </PaletteLiveStatusProvider>
    </TooltipProvider>
  )
}
