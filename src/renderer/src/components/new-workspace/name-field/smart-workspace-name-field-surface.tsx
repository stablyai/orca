import React, { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Command } from '@/components/ui/command'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { SmartWorkspaceSourceTabs } from '../source-search/SmartWorkspaceSourceTabs'
import { cn } from '@/lib/class-names'
import { isSourcePanelOpen } from './source-panel'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { WorkspaceEmojiSuggestionPopover } from '@/components/workspace-emoji/WorkspaceEmojiSuggestionPopover'
import { renderSmartWorkspaceCrossRepoDialog } from './smart-workspace-cross-repo-dialog'
import { renderSmartWorkspaceNameInput } from './smart-workspace-name-input-surface'
import { getJiraSourceStatusMessage } from '../source-search/jira-source-status-message'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

const SourceResults = lazyWithPreload(
  () =>
    import('./smart-workspace-source-results-surface').then((module) => ({
      default: module.SmartWorkspaceSourceResults
    })),
  { reloadKey: 'smart-workspace-source-results', retryWhileNeeded: true }
)

function SmartWorkspaceSourcePopover({
  controller,
  t,
  sourcesOpen,
  header
}: {
  controller: SmartWorkspaceNameFieldController
  t: Translate
  sourcesOpen: boolean
  /** The start page's search moves in here, so its prompt box stays as it was. */
  header?: React.ReactNode
}): React.JSX.Element {
  // Warm the children with the field. Radix must own dismissal even while the import is pending.
  useEffect(() => SourceResults.preload(), [])
  const { localInputRef, mode, tabsListRef, resultsRetryRef } = controller
  const focusInput = () => localInputRef.current?.focus({ preventScroll: true })
  const hasFilterHeader = mode === 'gitlab' || mode === 'linear' || mode === 'jira'
  const maxHeight = header
    ? 'min(var(--radix-popover-content-available-height,22rem),22rem)'
    : controller.startPage
      ? 'min(var(--radix-popover-content-available-height,16rem),16rem)'
      : hasFilterHeader
        ? 'min(var(--radix-popover-content-available-height,8rem),8rem)'
        : 'min(var(--radix-popover-content-available-height,7rem),7rem)'

  return (
    <PopoverContent
      data-workspace-source-suggestions="true"
      align="start"
      side="bottom"
      sideOffset={4}
      avoidCollisions={false}
      scrollable={!header}
      data-workspace-source-panel={header ? '' : undefined}
      className={cn(
        'flex w-[var(--radix-popover-trigger-width)] flex-col',
        // Hidden with its search field, the panel could not take focus while the list loads.
        header
          ? 'rounded-xl border-border shadow-floating backdrop-blur-none'
          : 'empty:invisible has-[>[role=status]:empty]:invisible'
      )}
      // Why: results must not cover the create-workspace dialog's submit footer; the start page's do, so they are solid.
      style={{ maxHeight, backgroundColor: controller.startPage ? 'var(--popover)' : undefined }}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (header) {
          focusInput()
        }
      }}
      onCloseAutoFocus={(event) => {
        if (header) {
          event.preventDefault()
          if (document.activeElement === document.body) {
            controller.onPlainEnter?.()
          }
        }
      }}
      onEscapeKeyDown={(event) => {
        if (header) {
          // In the input Escape is the page's, which also gives back a typed #.
          event.preventDefault()
          if (event.target !== localInputRef.current) {
            event.stopPropagation()
            focusInput()
          }
          return
        }
        if (event.target === resultsRetryRef.current) {
          focusInput()
        }
      }}
      // Tab comes from outside this portal, so the popover misses the key that reveals its ring.
      onFocusCapture={(event) => {
        if (resultsRetryRef.current) {
          event.currentTarget.removeAttribute('data-suppress-initial-focus-ring')
        }
      }}
      onInteractOutside={(event) => {
        // The input and tabs are outside the content but belong to the same picker.
        const target = event.target
        if (
          target instanceof Node &&
          (localInputRef.current?.contains(target) || tabsListRef.current?.contains(target))
        ) {
          event.preventDefault()
        }
      }}
    >
      {header}
      <RecoverableRenderErrorBoundary
        boundaryId="new-workspace.source-results"
        surface="modal"
        // Reopening retries a chunk that failed to load.
        resetKey={sourcesOpen}
        onReset={focusInput}
        fallback={({ reset }) => (
          <div role="alert" className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
            {t(
              'auto.components.error.boundaries.RecoverableRenderErrorBoundary.ab855c11f4',
              'This part of Orca hit an error.'
            )}
            <Button
              ref={resultsRetryRef}
              type="button"
              variant="outline"
              size="xs"
              onKeyDown={(event) => {
                // cmdk cancels the native button click when Enter bubbles through the portal.
                if (event.key === 'Enter') {
                  event.stopPropagation()
                }
                // Leave the popover's one-button focus loop in the input's normal tab order.
                if (event.key === 'Tab') {
                  event.stopPropagation()
                  if (event.shiftKey) {
                    event.preventDefault()
                  }
                  focusInput()
                }
              }}
              onClick={reset}
            >
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        )}
      >
        {/* Radix keeps content during exit. Only already loaded results can animate out. */}
        {sourcesOpen || SourceResults.isLoaded() ? (
          <SourceResults.WithFallback
            fallback={
              // Avoid flashing a loading state on a fast load or Retry.
              <DelayedLoadingStatus
                label={t('common.loading', 'Loading…')}
                delayMs={350}
                showNowRef={controller.showResultsLoadingRef}
                className="mx-3 my-2"
              />
            }
            controller={controller}
            t={t}
          />
        ) : null}
      </RecoverableRenderErrorBoundary>
    </PopoverContent>
  )
}

export function renderSmartWorkspaceNameField(
  controller: SmartWorkspaceNameFieldController,
  t: Translate = translate
): React.JSX.Element {
  const {
    mode,
    localInputRef,
    disabled,
    selectedSource,
    open,
    handleSourcePopoverOpenChange,
    resolvedCommandValue,
    isQueryStale,
    setCommandValue,
    jiraSource,
    jiraStatusId,
    linearStatusId,
    unresolvedLinearUrlIntent,
    onOpenJiraSettings,
    emojiMenuOpen,
    resolvedEmojiCommandValue,
    emojiSuggestions,
    setEmojiCommandValue,
    handleEmojiSelect,
    setEmojiCursor
  } = controller
  const sourcesOpen = !disabled && open && mode !== 'text' && selectedSource === null
  const { startPage } = controller
  const sourceTabs =
    controller.textOnly || (startPage && (!startPage.browsesSources || selectedSource)) ? null : (
      <SmartWorkspaceSourceTabs
        model={controller}
        onModeChange={controller.handleModeChange}
        inputRef={controller.localInputRef}
        tabsListRef={controller.tabsListRef}
        labelled={startPage !== undefined}
      />
    )
  const input = (
    <div className={cn('relative min-w-0', startPage && 'flex min-h-9 items-center')}>
      {renderSmartWorkspaceNameInput(controller, t)}
    </div>
  )
  const inPanel = isSourcePanelOpen(controller)

  return (
    <div
      ref={controller.fieldRef}
      data-source-panel-open={inPanel ? '' : undefined}
      className={cn('min-w-0', !startPage && 'space-y-1.5')}
    >
      {startPage ? null : sourceTabs}
      <Popover
        open={sourcesOpen}
        onOpenChange={(next) => {
          handleSourcePopoverOpenChange(next)
          if (!next && inPanel) {
            startPage?.onDismiss()
          }
        }}
      >
        <Command
          value={resolvedCommandValue}
          onValueChange={(next) => {
            // cmdk re-emits on row reshapes; freeze selection while debounce trails the input.
            if (isQueryStale) {
              return
            }
            setCommandValue(next)
          }}
          shouldFilter={false}
          className="overflow-visible bg-transparent"
        >
          {startPage ? (
            <>
              <PopoverAnchor virtualRef={inPanel ? startPage.box : startPage.row} />
              {inPanel ? null : input}
            </>
          ) : (
            <PopoverAnchor asChild>{input}</PopoverAnchor>
          )}
          {/* Keyed, so a pick takes the panel's input away at once instead of fading a second one. */}
          <SmartWorkspaceSourcePopover
            key={inPanel ? 'panel' : 'list'}
            controller={controller}
            t={t}
            sourcesOpen={sourcesOpen}
            header={
              inPanel ? (
                <div className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border pr-2 pl-1">
                  <div className="min-w-56 flex-1">{input}</div>
                  {sourceTabs}
                </div>
              ) : undefined
            }
          />
        </Command>
      </Popover>
      {jiraSource.intent ? (
        <div
          id={jiraStatusId}
          role="status"
          aria-live="polite"
          className={cn(
            'flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground',
            !jiraSource.loading &&
              !jiraSource.errorKind &&
              jiraSource.accountChoices.length === 0 &&
              'sr-only'
          )}
        >
          <span>{getJiraSourceStatusMessage(jiraSource, t, controller.jiraRelayedWslMachine)}</span>
          {jiraSource.errorKind === 'disconnected' && onOpenJiraSettings ? (
            <Button type="button" variant="link" size="xs" onClick={onOpenJiraSettings}>
              {t('auto.components.new.workspace.SmartWorkspaceNameField.openSettings', 'Settings')}
            </Button>
          ) : jiraSource.errorKind === 'read-failed' ? (
            <Button type="button" variant="link" size="xs" onClick={jiraSource.retry}>
              {t('auto.components.new.workspace.SmartWorkspaceNameField.retryJira', 'Retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {unresolvedLinearUrlIntent ? (
        <div id={linearStatusId} role="status" aria-live="polite" className="sr-only">
          {t(
            'auto.components.new.workspace.SmartWorkspaceNameField.loadingLinearIssue',
            'Loading Linear issue…'
          )}
        </div>
      ) : null}
      <WorkspaceEmojiSuggestionPopover
        anchorRef={localInputRef}
        open={emojiMenuOpen}
        commandValue={resolvedEmojiCommandValue}
        heading={t('auto.components.new.workspace.SmartWorkspaceNameField.emoji', 'Emoji')}
        suggestions={emojiSuggestions}
        onCommandValueChange={setEmojiCommandValue}
        onSelect={handleEmojiSelect}
        onOpenChange={(next) => {
          if (!next) {
            setEmojiCursor(null)
          }
        }}
      />
      {renderSmartWorkspaceCrossRepoDialog(controller, t)}
    </div>
  )
}
