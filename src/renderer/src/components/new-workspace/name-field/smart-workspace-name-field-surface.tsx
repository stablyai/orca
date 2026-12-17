import React from 'react'
import { Button } from '@/components/ui/button'
import { Command } from '@/components/ui/command'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { SmartWorkspaceSourceTabs } from '../source-search/SmartWorkspaceSourceTabs'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { WorkspaceEmojiSuggestionPopover } from '@/components/workspace-emoji/WorkspaceEmojiSuggestionPopover'
import { renderSmartWorkspaceCrossRepoDialog } from './smart-workspace-cross-repo-dialog'
import { renderSmartWorkspaceNameInput } from './smart-workspace-name-input-surface'
import { getJiraSourceStatusMessage } from '../source-search/jira-source-status-message'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

// The popover opens only after interaction; mounting this with the field warms it before then.
const SourceResults = lazyWithPreload(
  () =>
    import('./smart-workspace-source-results-surface').then((module) => ({
      default: module.SmartWorkspaceSourceResults
    })),
  { reloadKey: 'smart-workspace-source-results' }
)

const renderNoResults = (): null => null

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

  return (
    <div className="min-w-0 space-y-1.5">
      {controller.textOnly ? null : (
        <SmartWorkspaceSourceTabs
          model={controller}
          onModeChange={controller.handleModeChange}
          inputRef={controller.localInputRef}
          tabsListRef={controller.tabsListRef}
        />
      )}
      <Popover open={sourcesOpen} onOpenChange={handleSourcePopoverOpenChange}>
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
          <PopoverAnchor asChild>
            <div className="relative min-w-0">{renderSmartWorkspaceNameInput(controller, t)}</div>
          </PopoverAnchor>
          <RecoverableRenderErrorBoundary
            boundaryId="new-workspace.source-results"
            surface="modal"
            // Reopening retries a chunk that failed to load.
            resetKey={open}
            fallback={renderNoResults}
          >
            {/* Closed: a failed load waits for the reopen retry instead of reloading the window. */}
            <SourceResults.WithFallback
              fallback={null}
              recoveryEnabled={sourcesOpen}
              controller={controller}
              t={t}
            />
          </RecoverableRenderErrorBoundary>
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
