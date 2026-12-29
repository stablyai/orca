import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { useQuickOpenInteraction } from './use-quick-open-interaction'
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem
} from '@/components/ui/command'
import { Collapse } from '@/components/ui/collapse'
import {
  FilePathCursorTooltip,
  splitTrailingSegment
} from '@/components/file-actions/file-path-cursor-tooltip'
import {
  parseQuickOpenQueryTarget,
  preferListedQuickOpenTarget,
  isQuickOpenAbsolutePath
} from '../../../../../shared/quick-open/quick-open-query-target'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { openQuickOpenFile } from './quick-open-file-navigation'
import { rankQuickOpenFilesWithHistory } from './quick-open-history-ranking'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'
import { useTranslate } from '@/i18n/use-translate'
import {
  parseQuickOpenInstallRgGuidance,
  QuickOpenInstallRgGuidance
} from '@/components/file-actions/quick-open/quick-open-install-rg-guidance'
import {
  openWorkspaceSymbolHit,
  useQuickOpenWorkspaceSymbols
} from './use-quick-open-workspace-symbols'
import {
  QuickOpenWorkspaceSymbolsList,
  workspaceSymbolItemValue
} from './QuickOpenWorkspaceSymbolsList'
import type { WorkspaceSymbolHit } from '@/lib/editor/navigation/workspace-symbol-resolver'
import { appStoreActions } from '@/store/actions'

const QUICK_OPEN_CLOSE_LINGER_MS = 300

function FooterKey({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="rounded-full border border-border/60 bg-muted/35 px-2 py-0.5 text-[10px] font-medium text-foreground/85">
      {children}
    </span>
  )
}

export default function QuickOpen(): React.JSX.Element | null {
  const visible = useAppStoreKey('activeModal', (activeModal) => activeModal === 'quick-open')
  const [lingering, setLingering] = useState(visible)
  useEffect(() => {
    if (visible) {
      setLingering(true)
      return
    }
    // Retain scan cancellation/exit animation before releasing remote file state.
    const timer = window.setTimeout(() => setLingering(false), QUICK_OPEN_CLOSE_LINGER_MS)
    return () => window.clearTimeout(timer)
  }, [visible])

  if (!visible && !lingering) {
    return null
  }
  return <QuickOpenContent visible={visible} />
}

function QuickOpenContent({ visible }: { visible: boolean }): React.JSX.Element {
  const t = useTranslate()
  const closeModal = appStoreActions.closeModal
  const modalData = useAppStoreKey('modalData')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorktree = useActiveWorktree()

  const inputRef = useRef<HTMLInputElement>(null)
  const initialModalQuery =
    typeof modalData?.initialQuery === 'string' ? modalData.initialQuery : ''
  const [query, setQuery] = useState(initialModalQuery)
  const deferredQuery = useDeferredValue(query)
  const isSymbolMode = query.trimStart().startsWith('#')
  const isDeferredSymbolMode = deferredQuery.trimStart().startsWith('#')
  const symbolQuery = isSymbolMode ? query.trimStart().slice(1) : ''
  const parsedTarget = useMemo(() => parseQuickOpenQueryTarget(deferredQuery), [deferredQuery])
  const absoluteQuery = isQuickOpenAbsolutePath(parsedTarget.pathQuery)
  const [openError, setOpenError] = useState<string | null>(null)
  const { opening, invalidate, begin } = useQuickOpenInteraction(activeWorktreeId)
  const [selectedPath, setSelectedPath] = useState('')
  const worktreePath = workspaceFileRoot(activeWorktree)
  const history = useQuickOpenHistory(activeWorktreeId, worktreePath)
  const {
    files,
    loading: listing,
    loadError,
    truncated,
    recentError,
    hostSearch
  } = useRuntimeFileListForWorktree({
    enabled: visible && !absoluteQuery && !isSymbolMode && !isDeferredSymbolMode,
    worktreeId: activeWorktreeId,
    query: parsedTarget.pathQuery,
    recentPaths: history,
    whenCapped: 'search-host'
  })
  const workspaceSymbols = useQuickOpenWorkspaceSymbols({
    enabled: visible && isSymbolMode,
    worktreeId: activeWorktreeId,
    worktreePath,
    query: symbolQuery
  })

  // Restore the opening surface because Radix trigger restoration is suppressed.
  const { captureReturnFocus, skipReturnFocus } = useModalReturnFocus(visible, {
    preferCapturedElement: 'if-takes-typing'
  })

  // Reset only on open; file-load/exclusion identity changes must not erase a typed query.
  const [previousVisible, setPreviousVisible] = useState(visible)
  if (visible !== previousVisible) {
    setPreviousVisible(visible)
    if (visible) {
      if (query !== initialModalQuery) {
        setQuery(initialModalQuery)
      }
      setSelectedPath('')
      setOpenError(null)
    }
  }

  const effectiveTarget = useMemo(
    () => preferListedQuickOpenTarget(deferredQuery, parsedTarget, files),
    [files, deferredQuery, parsedTarget]
  )
  const filtered = useMemo(() => {
    if (isSymbolMode) {
      return []
    }
    if (absoluteQuery) {
      return [{ path: parsedTarget.pathQuery, score: 0 }]
    }
    return rankQuickOpenFilesWithHistory(
      effectiveTarget.pathQuery,
      files,
      history,
      () => worktreeHostFoldsUnicodeSpellings(activeWorktreeId, worktreePath),
      hostSearch?.matches
    )
  }, [
    isSymbolMode,
    absoluteQuery,
    parsedTarget.pathQuery,
    effectiveTarget.pathQuery,
    files,
    hostSearch?.matches,
    history,
    activeWorktreeId,
    worktreePath
  ])
  const loading = listing || (hostSearch?.pending === true && filtered.length === 0)

  const closeForOpenedFile = useCallback(() => {
    skipReturnFocus()
    closeModal()
  }, [closeModal, skipReturnFocus])

  const handleSelect = useCallback(
    async (selectedPath: string) => {
      if (!activeWorktreeId || !worktreePath || opening) {
        return
      }
      const interaction = begin()
      setOpenError(null)
      try {
        await openQuickOpenFile(
          selectedPath,
          activeWorktreeId,
          worktreePath,
          effectiveTarget,
          deferredQuery,
          interaction.assertCurrent,
          closeForOpenedFile
        )
      } catch (error) {
        if (interaction.isCurrent()) {
          setOpenError(errorMessage(error))
        }
      } finally {
        interaction.finish()
      }
    },
    [
      activeWorktreeId,
      worktreePath,
      effectiveTarget,
      deferredQuery,
      opening,
      begin,
      closeForOpenedFile
    ]
  )

  const handleSelectSymbol = useCallback(
    (hit: WorkspaceSymbolHit) => {
      if (!activeWorktreeId) {
        return
      }
      openWorkspaceSymbolHit(hit, activeWorktreeId, workspaceSymbols.runtimeEnvironmentId)
      closeForOpenedFile()
    },
    [activeWorktreeId, closeForOpenedFile, workspaceSymbols.runtimeEnvironmentId]
  )

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        invalidate()
        closeModal()
      }
    },
    [closeModal, invalidate]
  )

  const handleCloseAutoFocus = useCallback((e: Event) => {
    // Why: prevent Radix from stealing focus to the trigger element.
    e.preventDefault()
  }, [])

  const handleOpenAutoFocus = useCallback(
    (e: Event) => {
      captureReturnFocus()
      const input = inputRef.current
      if (!input) {
        return
      }
      // Why: Radix Dialog auto-focus selects prefilled input text, which would overwrite '#' on first keystroke.
      e.preventDefault()
      input.focus()
      const caret = input.value.length
      input.setSelectionRange(caret, caret)
    },
    [captureReturnFocus]
  )

  return (
    <CommandDialog
      open={visible}
      onOpenChange={handleOpenChange}
      shouldFilter={false}
      commandProps={{
        value: isSymbolMode
          ? workspaceSymbols.symbols.some((s) => workspaceSymbolItemValue(s) === selectedPath)
            ? selectedPath
            : workspaceSymbols.symbols[0]
              ? workspaceSymbolItemValue(workspaceSymbols.symbols[0])
              : ''
          : filtered.some((item) => item.path === selectedPath)
            ? selectedPath
            : (filtered[0]?.path ?? ''),
        onValueChange: setSelectedPath
      }}
      onOpenAutoFocus={handleOpenAutoFocus}
      onCloseAutoFocus={handleCloseAutoFocus}
      title={t('auto.components.QuickOpen.ec31e058f7', 'Go to file')}
      description={t('auto.components.QuickOpen.9e97f08d0f', 'Search for a file to open')}
    >
      <CommandInput
        ref={inputRef}
        placeholder={t('quickOpen.goToFileOrSymbolPlaceholder', 'Go to file (or #symbol)...')}
        aria-label={t('auto.components.QuickOpen.ec31e058f7', 'Go to file')}
        value={query}
        onValueChange={(value) => {
          invalidate()
          setQuery(value)
          setSelectedPath('')
          setOpenError(null)
        }}
        className="!h-9 !py-2"
      />
      <CommandList className="h-[min(360px,50vh)]">
        <div className="p-2">
          <Collapse open={Boolean(!isSymbolMode && recentError)}>
            <div role="status" className="wrap-anywhere px-3 py-2 text-xs text-muted-foreground">
              {recentError}
            </div>
          </Collapse>
          <Collapse open={Boolean(openError)}>
            <div role="alert" className="wrap-anywhere px-3 py-2 text-xs text-destructive">
              {openError}
            </div>
          </Collapse>
          {isSymbolMode ? (
            <QuickOpenWorkspaceSymbolsList
              query={symbolQuery}
              symbols={workspaceSymbols.symbols}
              loading={workspaceSymbols.loading}
              error={workspaceSymbols.error}
              disabled={opening}
              onSelectSymbol={handleSelectSymbol}
            />
          ) : loading && !absoluteQuery ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {t('auto.components.QuickOpen.722a21e1a8', 'Loading files...')}
            </div>
          ) : loadError && !absoluteQuery ? (
            (() => {
              const guidance = parseQuickOpenInstallRgGuidance(loadError)
              return guidance ? (
                <QuickOpenInstallRgGuidance
                  reason={guidance.reason}
                  command={guidance.command}
                  guidance={guidance.guidance}
                />
              ) : (
                <div className="py-6 px-4 text-center text-sm text-muted-foreground whitespace-pre-wrap">
                  {loadError}
                </div>
              )
            })()
          ) : filtered.length === 0 ? (
            <CommandEmpty>
              {t('auto.components.QuickOpen.74e2e1b3e4', 'No matching files.')}
            </CommandEmpty>
          ) : (
            filtered.map((item) => {
              const { directory, filename } = splitTrailingSegment(item.path)

              return (
                <CommandItem
                  key={item.path}
                  value={item.path}
                  onSelect={() => {
                    void handleSelect(item.path)
                  }}
                  disabled={opening}
                  // Why: CommandDialog's descendant rule otherwise adds 24px of vertical padding.
                  className="min-w-0 !p-0"
                >
                  {/* Use an inner tooltip trigger: cmdk overwrites CommandItem’s onPointerMove after spreading props. */}
                  <FilePathCursorTooltip path={item.path}>
                    <div className="flex w-full min-w-0 items-center gap-2 px-3 py-1">
                      <FileTypeIcon
                        filePath={item.path}
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      {/* Let the directory shrink before the filename. */}
                      <span className="min-w-0 max-w-full shrink-0 truncate text-foreground">
                        {filename}
                      </span>
                      {directory ? (
                        <span className="min-w-0 truncate text-muted-foreground">{directory}</span>
                      ) : null}
                    </div>
                  </FilePathCursorTooltip>
                </CommandItem>
              )
            })
          )}
          <Collapse open={Boolean(!isSymbolMode && truncated && !loading && !loadError)}>
            <div className="px-3 py-2 text-center text-xs text-muted-foreground">
              {t(
                'quickOpen.moreMatchesAvailable',
                'More matches may be available. Refine your search to narrow the results.'
              )}
            </div>
          </Collapse>
        </div>
      </CommandList>
      <div className="flex items-center justify-end border-t border-border/60 px-3.5 py-2.5 text-[11px] text-muted-foreground/82">
        <div className="flex items-center gap-2">
          <FooterKey>{t('auto.components.QuickOpen.250e5b2dfb', 'Enter')}</FooterKey>
          <span>{t('auto.components.QuickOpen.61b1c871a6', 'Open')}</span>
          <FooterKey>{t('auto.components.QuickOpen.95fccbae88', 'Esc')}</FooterKey>
          <span>{t('auto.components.QuickOpen.73b2c581f1', 'Close')}</span>
          <FooterKey>↑↓</FooterKey>
          <span>{t('auto.components.QuickOpen.1dbd3f59ff', 'Move')}</span>
        </div>
      </div>
      {/* Announce result count changes to assistive technology. */}
      <div aria-live="polite" className="sr-only">
        {isSymbolMode
          ? symbolQuery.trim().length >= 2 && !workspaceSymbols.loading
            ? `${workspaceSymbols.symbols.length}`
            : ''
          : deferredQuery.trim()
            ? t('auto.components.QuickOpen.filesFound', '{{count}} files found', {
                count: filtered.length,
                defaultValue_one: '{{count}} file found'
              })
            : ''}
      </div>
    </CommandDialog>
  )
}
