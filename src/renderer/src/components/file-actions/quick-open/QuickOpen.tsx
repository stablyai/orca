import { useQuickOpenInteraction } from './use-quick-open-interaction'
import React, { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem
} from '@/components/ui/command'
import {
  FilePathCursorTooltip,
  splitTrailingSegment
} from '@/components/file-actions/file-path-cursor-tooltip'
import {
  parseQuickOpenQueryTarget,
  isQuickOpenAbsolutePath
} from '../../../../../shared/quick-open/quick-open-query-target'
import { openQuickOpenFile } from './quick-open-file-navigation'
import {
  hasAvailableQuickOpenFile,
  rankQuickOpenFilesWithHistory
} from './quick-open-history-ranking'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'
import { useTranslate } from '@/i18n/use-translate'
import {
  parseQuickOpenInstallRgGuidance,
  QuickOpenInstallRgGuidance
} from '@/components/file-actions/quick-open/quick-open-install-rg-guidance'

const QUICK_OPEN_CLOSE_LINGER_MS = 300

function FooterKey({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="rounded-full border border-border/60 bg-muted/35 px-2 py-0.5 text-[10px] font-medium text-foreground/85">
      {children}
    </span>
  )
}

export default function QuickOpen(): React.JSX.Element | null {
  const visible = useAppStore((s) => s.activeModal === 'quick-open')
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
  const closeModal = useAppStore((s) => s.closeModal)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeWorktree = useActiveWorktree()

  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const parsedTarget = useMemo(() => parseQuickOpenQueryTarget(deferredQuery), [deferredQuery])
  const absoluteQuery = isQuickOpenAbsolutePath(parsedTarget.pathQuery)
  const [openError, setOpenError] = useState<string | null>(null)
  const { opening, invalidate, begin } = useQuickOpenInteraction(activeWorktreeId)
  const [selectedPath, setSelectedPath] = useState('')
  const worktreePath = activeWorktree?.path ?? null
  const history = useQuickOpenHistory(activeWorktreeId, worktreePath)
  const { files, loading, loadError, truncated, recentError } = useRuntimeFileListForWorktree({
    enabled: visible && !absoluteQuery,
    worktreeId: activeWorktreeId,
    query: parsedTarget.pathQuery,
    recentPaths: history
  })

  // Restore the opening surface because Radix trigger restoration is suppressed.
  const { captureReturnFocus, skipReturnFocus } = useModalReturnFocus(visible)

  // Reset only on open; file-load/exclusion identity changes must not erase a typed query.
  const [previousVisible, setPreviousVisible] = useState(visible)
  if (visible !== previousVisible) {
    setPreviousVisible(visible)
    if (visible && query !== '') {
      setQuery('')
    }
  }

  const effectiveTarget = useMemo(() => {
    if (parsedTarget.line === undefined && parsedTarget.column === undefined) {
      return parsedTarget
    }
    const trimmed = deferredQuery.trim()
    return hasAvailableQuickOpenFile(files, trimmed) ? { pathQuery: trimmed } : parsedTarget
  }, [files, deferredQuery, parsedTarget])
  const filtered = useMemo(() => {
    if (absoluteQuery) {
      return [{ path: parsedTarget.pathQuery, score: 0 }]
    }
    return rankQuickOpenFilesWithHistory(effectiveTarget.pathQuery, files, history)
  }, [absoluteQuery, parsedTarget.pathQuery, effectiveTarget.pathQuery, files, history])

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
          interaction.assertCurrent
        )
        interaction.assertCurrent()
        skipReturnFocus()
        closeModal()
      } catch (error) {
        if (interaction.isCurrent()) {
          setOpenError(error instanceof Error ? error.message : String(error))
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
      closeModal,
      skipReturnFocus
    ]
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

  const handleOpenAutoFocus = useCallback(() => {
    captureReturnFocus()
  }, [captureReturnFocus])

  return (
    <CommandDialog
      open={visible}
      onOpenChange={handleOpenChange}
      shouldFilter={false}
      commandProps={{
        value: filtered.some((item) => item.path === selectedPath)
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
        placeholder={t('auto.components.QuickOpen.1cb6ef47b7', 'Go to file...')}
        value={query}
        onValueChange={(value) => {
          invalidate()
          setQuery(value)
          setSelectedPath('')
          setOpenError(null)
        }}
        className="!h-9 !py-2"
      />
      <CommandList className="p-2">
        {recentError ? (
          <div role="status" className="px-3 py-2 text-xs text-muted-foreground">
            {recentError}
          </div>
        ) : null}
        {openError ? (
          <div role="alert" className="px-3 py-2 text-xs text-destructive">
            {openError}
          </div>
        ) : null}
        {loading && !absoluteQuery ? (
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
          <QuickOpenFileRows filtered={filtered} opening={opening} onSelect={handleSelect} />
        )}
        {truncated && !loading && !loadError ? (
          <div className="px-3 py-2 text-center text-xs text-muted-foreground">
            {t(
              'quickOpen.moreMatchesAvailable',
              'More matches may be available. Refine your search to narrow the results.'
            )}
          </div>
        ) : null}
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
        {deferredQuery.trim()
          ? t('auto.components.QuickOpen.filesFound', '{{count}} files found', {
              count: filtered.length,
              defaultValue_one: '{{count}} file found'
            })
          : ''}
      </div>
    </CommandDialog>
  )
}

const QuickOpenFileRows = memo(function QuickOpenFileRows({
  filtered,
  opening,
  onSelect
}: {
  filtered: readonly { path: string; score: number }[]
  opening: boolean
  onSelect: (path: string) => Promise<void>
}): React.JSX.Element {
  return (
    <>
      {filtered.map((item) => {
        const { directory, filename } = splitTrailingSegment(item.path)
        return (
          <CommandItem
            key={item.path}
            value={item.path}
            onSelect={() => {
              void onSelect(item.path)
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
      })}
    </>
  )
})
