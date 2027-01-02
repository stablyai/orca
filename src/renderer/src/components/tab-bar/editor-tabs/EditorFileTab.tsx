import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { useSortable } from '@dnd-kit/sortable'
import { TabRenameInput } from '../strip/TabRenameInput'
import { TabHoverCard } from '../strip/TabHoverCard'
import { basename } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { renameFileOnDisk } from '@/lib/editor/file-operations/rename-file'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { renamedFileName } from '../../../../../shared/file-names/renamed-file-name'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { STATUS_COLORS } from '../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../shared/git/status/git-status-labels'
import { getUntitledFileRoot } from '@/components/editor/panel/untitled-rename/untitled-file-rename-path'
import { preventMiddleButtonDefault } from '../strip/middle-button-default-guard'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { getDropIndicatorClasses, getTabRootStateClasses } from '../strip/drop-indicator'
import { canOpenMarkdownPreview } from '@/components/editor/view-mode/markdown-preview-controls'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { LazyEditorFileTabContextMenu } from './editor-file-tab-context-menu-lazy'
import { useTranslate } from '@/i18n/use-translate'
import { TAB_LABEL_WIDTH_CLASSES } from '../strip/tab-width-rules'
import { useTabStripSlotProps } from '../strip/use-tab-strip-slot-props'
import { CollapsedFileBadge, EditorFileTabStatusSlot } from './EditorFileTabCloseButton'
import { TabIconArea } from '../strip/TabIconArea'
import { useTabCollapse } from '../strip/collapsed-tabs'
import { useTabStripActivation } from '../strip/tab-strip-activation'
import { useTabContextMenuOpening } from '../strip/tab-context-menu-opening'
import { editorTabDocumentFolderAccess } from '@/lib/files/access/local-file-access'
import { useTabCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import { EditorFileTabIcon, TabLeadingIcon, type TabLeadingIconSpec } from '../strip/TabLeadingIcon'
import type { EditorFileTabProps } from './editor-file-tab-props'
import { appStoreActions } from '@/store/actions'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'

export default function EditorFileTab({
  file,
  isActive,
  isPinned,
  hasTabsToRight,
  hasTabsToLeft,
  tabCount,
  gitStatus: tabStatus,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseToLeft,
  onCloseSplitPane,
  onCloseAll,
  onMakePermanent,
  onTogglePin,
  dragData,
  dropIndicator
}: EditorFileTabProps): React.JSX.Element {
  const t = useTranslate()
  const placedElsewhere = useAppStoreKey('unifiedTabsByWorktree', (unifiedTabsByWorktree) =>
    file.tabId ? editorTabWorkspace(unifiedTabsByWorktree, file.tabId) !== file.worktreeId : false
  )
  const worktree = useWorktreeById(file.worktreeId, getOpenFileExecutionHostId(file))
  const repo = useAppStoreKey('repos', (repos) =>
    worktree ? resolveReviewRepository(repos, worktree) : null
  )
  const isConflictReview = file.mode === 'conflict-review'
  const customEditor = useTabCustomEditor(file)
  const leadingIcon: TabLeadingIconSpec = {
    kind: 'editor',
    file,
    customEditorIconUrl: customEditor?.iconUrl
  }
  // Keep dragged tabs anchored; only the insertion bar moves.
  const { attributes, listeners, setNodeRef } = useSortable({
    // Split copies share a file entity; unified tab IDs keep each copy independently draggable.
    id: file.tabId ?? file.id,
    data: { ...dragData, leadingIcon }
  })
  // Strike through missing paths only; changed content is explained by the editor’s on-disk banner.
  const isMissingFileMutation =
    file.externalMutation === 'deleted' || file.externalMutation === 'renamed'
  const resolvedLanguage =
    file.mode === 'diff'
      ? detectLanguage(file.relativePath)
      : isConflictReview
        ? 'plaintext'
        : file.language
  const canShowMarkdownPreview = canOpenMarkdownPreview({
    language: resolvedLanguage,
    mode: file.mode,
    diffSource: file.diffSource
  })
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  // Why: the stored flag outlives the setting (sessions persist it, other windows change it), so preview-ness is derived, never reconciled.
  const isPreviewTab = useAppStoreKey(
    'settings',
    (settings) => file.isPreview === true && settings?.editorPreviewTabsEnabled !== false
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const hasOpenedMenu = useLatchedOpen(menuOpen)
  const [isRenaming, setIsRenaming] = useState(false)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renameFocusFrameRef = useRef<number | null>(null)
  const restoreFocusFrameRef = useRef(0)
  const skipMenuFocusRestoreRef = useRef(false)
  // Escape unmounts the input and triggers focusout; suppress that trailing blur so cancel cannot commit.
  const renameCancelledRef = useRef(false)
  // Rename only concrete editable files; virtual/diff/conflict views and agent-owned read-only artifacts cannot safely move.
  const canRename = file.mode === 'edit' && !file.diffSource && !file.conflict && !file.readOnly
  const restoreEditorFocus = async (rename?: Promise<void> | null): Promise<void> => {
    const { activeWorktreeId } = useAppStore.getState()
    cancelAnimationFrame(restoreFocusFrameRef.current)
    // Typing into the old editor during a rename can be lost when it remounts.
    await rename
    // The focused rename input must unmount before focus counts as unclaimed.
    restoreFocusFrameRef.current = requestAnimationFrame(() => {
      if (useAppStore.getState().activeWorktreeId === activeWorktreeId) {
        // A renamed file loads again under its new path.
        focusFrontPane(dragData.worktreeId, null, { waitForContent: Boolean(rename) })
      }
    })
  }
  useEffect(() => () => cancelAnimationFrame(restoreFocusFrameRef.current), [])

  const openRenameInput = (): void => {
    if (!canRename) {
      return
    }
    cancelAnimationFrame(restoreFocusFrameRef.current)
    renameCancelledRef.current = false
    setIsRenaming(true)
  }

  /** Returns the rename it started, if any. */
  const commitRename = (): Promise<void> | null => {
    if (renameCancelledRef.current) {
      setIsRenaming(false)
      return null
    }
    const input = renameInputRef.current
    if (!input) {
      setIsRenaming(false)
      return null
    }
    const newName = renamedFileName(input.value, basename(file.filePath))
    // Consume Enter’s trailing blur so one action cannot rename twice against the old path.
    renameCancelledRef.current = true
    setIsRenaming(false)
    if (!newName) {
      return null
    }
    const worktreePath = getUntitledFileRoot(file, worktree?.path ?? null)
    return renameFileOnDisk({
      oldPath: file.filePath,
      newName,
      worktreeId: file.worktreeId,
      worktreePath,
      // Why: a file opened outside every project may be renamed to any path, wherever it lives.
      documentScoped: editorTabDocumentFolderAccess(useAppStore.getState(), file) !== undefined
    })
  }

  const setRenameInputElement = useCallback(
    (input: HTMLInputElement | null) => {
      if (renameFocusFrameRef.current !== null) {
        cancelAnimationFrame(renameFocusFrameRef.current)
        renameFocusFrameRef.current = null
      }
      renameInputRef.current = input
      if (!input) {
        return
      }
      // Wait for the input’s tab layout before focusing and selecting its text.
      renameFocusFrameRef.current = requestAnimationFrame(() => {
        renameFocusFrameRef.current = null
        if (renameInputRef.current !== input) {
          return
        }
        input.focus()
        const name = basename(file.filePath)
        const dotIndex = name.lastIndexOf('.')
        if (dotIndex > 0) {
          input.setSelectionRange(0, dotIndex)
        } else {
          input.select()
        }
      })
    },
    [file.filePath]
  )

  const tabStatusColor = tabStatus ? STATUS_COLORS[tabStatus] : undefined
  const tabStatusStyle = tabStatusColor
    ? { color: `var(--tab-status-ink, ${tabStatusColor})` }
    : undefined
  const tabStatusVariables:
    | (React.CSSProperties & { '--tab-status-mixed-ink': string })
    | undefined =
    tabStatus && tabStatusColor
      ? { '--tab-status-mixed-ink': `var(--tab-decoration-${tabStatus}, ${tabStatusColor})` }
      : undefined

  // Webview clicks bypass renderer pointerdown, so window blur dismisses menus Radix cannot detect as outside clicks.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [menuOpen])

  const middleClickCloses = !isPinned && !isRenaming
  const dragListeners = isRenaming ? undefined : listeners
  const activate = (by: 'press' | 'key'): void => {
    onActivate()
    // A file takes the keyboard as it mounts, and this one is on screen already. After a key press the
    // tab keeps it: a held Enter would be typed into the file.
    if (isActive && by === 'press') {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
      void restoreEditorFocus()
    }
  }
  const { onPointerDown, retirePendingActivation, onKeyDown } = useTabStripActivation({
    onActivate: activate,
    disabled: isRenaming
  })
  const handleMenuOpenChange = useTabContextMenuOpening(
    dragData.worktreeId,
    setMenuOpen,
    retirePendingActivation
  )
  const { collapsed, toggleOnDoubleClick } = useTabCollapse(dragData.unifiedTabId, !isRenaming)
  const slotProps = useTabStripSlotProps(file.tabId ?? file.id, isActive, collapsed)

  const tabRoot = (
    <div
      ref={setNodeRef}
      data-tab-id={file.tabId ?? file.id}
      data-active={isActive ? 'true' : 'false'}
      data-closes-on-middle-click={middleClickCloses}
      data-pinned={isPinned ? 'true' : 'false'}
      {...attributes}
      {...dragListeners}
      className={`w-full group relative flex items-center h-pill px-2 text-xs cursor-pointer select-none ${getDropIndicatorClasses(dropIndicator ?? null)} ${getTabRootStateClasses(isActive)}`}
      style={tabStatusVariables}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        onPointerDown(
          e,
          dragListeners?.onPointerDown as ((event: React.PointerEvent<Element>) => void) | undefined
        )
      }}
      onDoubleClick={(e) => {
        // An expanded preview tab keeps its double-click: it makes the tab permanent.
        if (isPreviewTab && !collapsed) {
          onMakePermanent?.()
        } else {
          toggleOnDoubleClick(e)
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
        }
      }}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          e.stopPropagation()
          if (middleClickCloses) {
            onClose()
          }
        }
      }}
    >
      <TabIconArea
        collapsed={collapsed}
        isPinned={isPinned}
        badge={<CollapsedFileBadge isDirty={file.isDirty} isMissing={isMissingFileMutation} />}
      >
        <TabLeadingIcon spec={leadingIcon} isActive={isActive} />
      </TabIconArea>
      <span
        className={
          collapsed
            ? 'sr-only'
            : cn(
                'mr-1 flex min-w-0 flex-1 items-baseline gap-1',
                // In a crowded strip the file name keeps its room and the "deleted" note drops out of sight.
                isMissingFileMutation && !isRenaming && 'h-4 flex-wrap overflow-hidden'
              )
        }
      >
        {isRenaming ? (
          <TabRenameInput
            ref={setRenameInputElement}
            aria-label={t(
              'auto.components.tab.bar.EditorFileTab.3da7445c84',
              'Rename file {{value0}}',
              { value0: basename(file.filePath) }
            )}
            defaultValue={basename(file.filePath)}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              // IME candidate confirmation must not commit the rename.
              if (isImeCompositionKeyDown(e)) {
                return
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                e.stopPropagation()
                void restoreEditorFocus(commitRename())
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                renameCancelledRef.current = true
                setIsRenaming(false)
                void restoreEditorFocus()
              }
            }}
            onBlur={(event) => runOnFieldLeave(event.currentTarget, () => void commitRename())}
          />
        ) : (
          <span
            className={cn(
              TAB_LABEL_WIDTH_CLASSES,
              isPreviewTab && 'italic',
              isMissingFileMutation &&
                'min-w-[calc-size(max-content,min(size,1.75rem))] line-through'
            )}
            style={tabStatusStyle}
            onDoubleClick={(e) => {
              if (isPreviewTab && onMakePermanent) {
                e.stopPropagation()
                onMakePermanent()
                return
              }
              // Preview double-click promotes the tab; rename filename text only after it is permanent.
              if (!canRename) {
                return
              }
              e.stopPropagation()
              openRenameInput()
            }}
          >
            {getEditorDisplayLabel(file, undefined, t)}
            {placedElsewhere && repo ? ` · ${repo.displayName}` : ''}
          </span>
        )}
        {isMissingFileMutation && !isRenaming && (
          <span className="shrink-0 text-[10px] leading-none font-semibold tracking-wide text-muted-foreground">
            {file.externalMutation}
          </span>
        )}
        {tabStatus && !isRenaming && !isMissingFileMutation && (
          <span
            className="shrink-0 text-[10px] leading-none font-semibold tracking-wide"
            style={tabStatusStyle}
          >
            {STATUS_LABELS[tabStatus]}
          </span>
        )}
      </span>
      {!collapsed && (
        <EditorFileTabStatusSlot
          isDirty={file.isDirty}
          isPinned={isPinned}
          showsSelectionChrome={isActive}
          onClose={onClose}
        />
      )}
    </div>
  )

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleMenuOpenChange} modal={false}>
      <ContextMenuTrigger asChild>
        <div
          {...slotProps}
          onContextMenu={() => {
            window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
            handleMenuOpenChange(true)
          }}
        >
          {isRenaming || menuOpen ? (
            tabRoot
          ) : (
            <TabHoverCard
              title={`${getEditorDisplayLabel(file, undefined, t)}${placedElsewhere && repo ? ` · ${repo.displayName}` : ''}`}
              programName={customEditor?.title ?? t('tabHoverCard.editor', 'Editor')}
              icon={
                <EditorFileTabIcon
                  file={file}
                  customEditorIconUrl={customEditor?.iconUrl}
                  className="size-4"
                />
              }
              description={file.relativePath}
            >
              {tabRoot}
            </TabHoverCard>
          )}
        </div>
      </ContextMenuTrigger>

      {hasOpenedMenu ? (
        <LazyOverlayBoundary
          boundaryId="tab.editor-context-menu"
          openKey={menuOpen}
          onFail={() => setMenuOpen(false)}
        >
          <LazyEditorFileTabContextMenu
            fallback={null}
            file={file}
            unifiedTabId={dragData.unifiedTabId}
            groupId={dragData.groupId}
            isPinned={isPinned}
            isRenaming={isRenaming}
            hasTabsToRight={hasTabsToRight}
            hasTabsToLeft={hasTabsToLeft}
            tabCount={tabCount}
            canRename={canRename}
            canShowMarkdownPreview={canShowMarkdownPreview}
            resolvedLanguage={resolvedLanguage}
            repoConnectionId={repo?.connectionId ?? null}
            skipMenuFocusRestoreRef={skipMenuFocusRestoreRef}
            onActivate={onActivate}
            onOpenRenameInput={openRenameInput}
            onTogglePin={onTogglePin}
            onClose={onClose}
            onCloseOthers={onCloseOthers}
            onCloseAll={onCloseAll}
            onCloseToRight={onCloseToRight}
            onCloseToLeft={onCloseToLeft}
            onCloseSplitPane={onCloseSplitPane}
            onOpenMarkdownPreview={openMarkdownPreview}
          />
        </LazyOverlayBoundary>
      ) : null}
    </ContextMenu>
  )
}
