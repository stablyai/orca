import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { MoreHorizontal, PanelLeft, Pilcrow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { shouldIgnoreTrimWhitespace } from '../../../../../shared/source-control/diff/diff-whitespace'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'
import { appStoreActions } from '@/store/actions'

type DiffLayout = 'unified' | 'split'

/**
 * A tree toggle whose pressed control had keyboard focus, as opposed to a restored preference or a
 * pointer press that never focused it; only that toggle hands focus to the replacement control.
 */
export function useUserFileTreeToggle(
  fileTreeCollapsed: boolean,
  setFileTreeCollapsed: (collapsed: boolean) => void
): {
  toggle: (collapsed: boolean, control?: Element | null) => void
  userInitiatedRef: React.RefObject<boolean>
} {
  const t = useTranslate()
  const collapseTreeLabel = t(
    'auto.components.editor.CombinedDiffFileTree.21783df79f',
    'Collapse file tree'
  )
  const userInitiatedRef = useRef(false)
  // Why: any deliberate focus or pointer move after the press releases the handoff.
  useEffect(() => {
    const release = (): void => {
      userInitiatedRef.current = false
    }
    document.addEventListener('pointerdown', release, true)
    document.addEventListener('focusin', release, true)
    return () => {
      document.removeEventListener('pointerdown', release, true)
      document.removeEventListener('focusin', release, true)
    }
  }, [])
  const toggle = useCallback(
    (collapsed: boolean, control?: Element | null) => {
      if (collapsed === fileTreeCollapsed) {
        return
      }
      // Why: only the activating control owns focus; the shared tree's collapse button is matched by its label.
      const active = document.activeElement
      userInitiatedRef.current = control
        ? active === control
        : active instanceof HTMLButtonElement &&
          active.getAttribute('aria-label') === collapseTreeLabel
      setFileTreeCollapsed(collapsed)
    },
    [collapseTreeLabel, fileTreeCollapsed, setFileTreeCollapsed]
  )
  return { toggle, userInitiatedRef }
}

export function PRFilesDiffToolbar({
  files,
  changedCount,
  fileTreeCollapsed,
  allSectionsCollapsed,
  sideBySide,
  onFileTreeCollapsedChange,
  treeToggleUserInitiatedRef,
  onToggleAllCollapsed
}: {
  files: GitHubPRFile[]
  changedCount: number
  fileTreeCollapsed: boolean
  allSectionsCollapsed: boolean
  sideBySide: boolean
  onFileTreeCollapsedChange: (collapsed: boolean, control?: Element | null) => void
  treeToggleUserInitiatedRef: React.RefObject<boolean>
  onToggleAllCollapsed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const diffShowWhitespace = useAppStoreKey('settings', (settings) => settings?.diffShowWhitespace)
  const diffWordWrap = useAppStoreKey('settings', (settings) => settings?.diffWordWrap)
  const updateSettings = appStoreActions.updateSettings
  const hideWhitespace = shouldIgnoreTrimWhitespace(diffShowWhitespace)
  const viewedCount = files.filter(isPRFileViewed).length
  const viewedPercent = files.length > 0 ? (viewedCount / files.length) * 100 : 0
  const layout: DiffLayout = sideBySide ? 'split' : 'unified'
  const fileTreeLabel = t('auto.components.PullRequestPage.319cf2d54b', 'Show file tree')
  const collapseTreeLabel = t(
    'auto.components.editor.CombinedDiffFileTree.21783df79f',
    'Collapse file tree'
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const showTreeButtonRef = useRef<HTMLButtonElement>(null)
  const previousTreeCollapsedRef = useRef(fileTreeCollapsed)
  // Why: each tree toggle unmounts the control that was pressed; hand focus to the one that replaces it.
  useLayoutEffect(() => {
    if (previousTreeCollapsedRef.current === fileTreeCollapsed) {
      return
    }
    previousTreeCollapsedRef.current = fileTreeCollapsed
    const userInitiated = treeToggleUserInitiatedRef.current
    treeToggleUserInitiatedRef.current = false
    const active = document.activeElement
    if (!userInitiated || (active && active !== document.body)) {
      return
    }
    const target = fileTreeCollapsed
      ? showTreeButtonRef.current
      : [
          ...(rootRef.current?.parentElement?.querySelectorAll<HTMLButtonElement>(
            'button[aria-label]'
          ) ?? [])
        ].find((button) => button.getAttribute('aria-label') === collapseTreeLabel)
    target?.focus()
  }, [collapseTreeLabel, fileTreeCollapsed, treeToggleUserInitiatedRef])
  const hideWhitespaceLabel = t('auto.components.PullRequestPage.hideWhitespace', 'Hide whitespace')
  const unifiedLabel = t('auto.components.PullRequestPage.diffUnified', 'Unified')
  const splitLabel = t('auto.components.PullRequestPage.diffSplit', 'Split')
  const toggleHideWhitespace = (): void => {
    void updateSettings({ diffShowWhitespace: hideWhitespace })
  }
  const changeLayout = (value: string): void => {
    void updateSettings({ diffDefaultView: value === 'split' ? 'side-by-side' : 'inline' })
  }

  return (
    <div
      ref={rootRef}
      className="sticky top-0 z-20 flex h-10 shrink-0 items-center gap-2 border-b border-border bg-background px-6 text-xs text-muted-foreground"
    >
      {/* Why: the open tree has its own collapse control, so the toolbar offers only the way back. */}
      {fileTreeCollapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={showTreeButtonRef}
              type="button"
              variant="ghost"
              size="icon-toolbar"
              className="-ml-1.5 @max-2xl:hidden"
              aria-label={fileTreeLabel}
              onClick={(event) => onFileTreeCollapsedChange(false, event.currentTarget)}
            >
              <PanelLeft className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {fileTreeLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <span
        className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-muted @max-lg:hidden"
        aria-hidden
      >
        <span
          className="block h-full rounded-full bg-status-success"
          style={{ width: `${viewedPercent}%` }}
        />
      </span>
      <span className="min-w-0 truncate">
        {t('auto.components.PullRequestPage.filesViewedShort', '{{viewed}}/{{count}} viewed', {
          viewed: viewedCount,
          count: files.length
        })}
        {changedCount > 0 && (
          <>
            {' '}
            ·{' '}
            {t('github.viewed.changedCount', '{{count}} changed since viewed', {
              count: changedCount
            })}
          </>
        )}
      </span>
      <span className="min-w-0 flex-1" />
      <ToggleGroup
        type="single"
        variant="outline"
        size="xs"
        aria-label={t('auto.components.PullRequestPage.diffOptions', 'Diff options')}
        className="@max-2xl:hidden"
        value={layout}
        onValueChange={(value) => {
          if (value) {
            changeLayout(value)
          }
        }}
      >
        <ToggleGroupItem value="unified" className="h-7">
          {unifiedLabel}
        </ToggleGroupItem>
        <ToggleGroupItem value="split" className="h-7">
          {splitLabel}
        </ToggleGroupItem>
      </ToggleGroup>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-toolbar"
            className="@max-2xl:hidden"
            aria-label={hideWhitespaceLabel}
            aria-pressed={hideWhitespace}
            onClick={toggleHideWhitespace}
          >
            <Pilcrow className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {hideWhitespaceLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-toolbar"
            className="-mr-1.5"
            aria-label={t('auto.components.PullRequestPage.diffOptions', 'Diff options')}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuCheckboxItem checked={hideWhitespace} onCheckedChange={toggleHideWhitespace}>
            {hideWhitespaceLabel}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={diffWordWrap === true}
            onCheckedChange={(checked) => void updateSettings({ diffWordWrap: checked === true })}
          >
            {t('auto.components.PullRequestPage.wrapLines', 'Wrap lines')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem inset onSelect={onToggleAllCollapsed}>
            {allSectionsCollapsed
              ? t('auto.components.PullRequestPage.eb722a5a8c', 'Expand all')
              : t('auto.components.PullRequestPage.dd94111c18', 'Collapse all')}
          </DropdownMenuItem>
          {/* Why: the menu is portaled outside the page's container query, so it always carries the layout the toolbar hides when narrow. */}
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={layout}
            aria-label={t('auto.components.PullRequestPage.diffOptions', 'Diff options')}
            onValueChange={changeLayout}
          >
            <DropdownMenuRadioItem value="unified">{unifiedLabel}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="split">{splitLabel}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
