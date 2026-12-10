import { useCallback, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Loader2, PanelRight, RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  clampSidePanelWidth,
  setSidePanelWidth,
  useSidePanelWidth,
  type SidePanelSyncStatus
} from './native-chat-side-panel-state'
import type { NativeChatSidePanelController } from './use-native-chat-side-panel'
import { NativeChatSidePanelBody } from './NativeChatSidePanelBody'

export function NativeChatSidePanelShell({
  width,
  syncStatus,
  parentWorking,
  onResizeWidth,
  onReset,
  onClose,
  children
}: {
  width: number
  syncStatus: SidePanelSyncStatus
  parentWorking: boolean
  onResizeWidth?: (nextWidth: number) => void
  onReset: () => void
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const dragStartRef = useRef<{ x: number; width: number } | null>(null)

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!onResizeWidth) {
        return
      }
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      dragStartRef.current = { x: event.clientX, width }
    },
    [onResizeWidth, width]
  )

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current || !onResizeWidth) {
        return
      }
      const delta = dragStartRef.current.x - event.clientX
      onResizeWidth(clampSidePanelWidth(dragStartRef.current.width + delta))
    },
    [onResizeWidth]
  )

  const handleResizePointerEnd = useCallback(() => {
    dragStartRef.current = null
  }, [])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) {
        return
      }
      // Escape inside the side panel closes it without interrupting the running main chat.
      event.stopPropagation()
      onClose()
    },
    [onClose]
  )

  const syncLabel =
    syncStatus.kind === 'idle'
      ? t('components.native-chat.sidePanel.syncAuto', 'Live sync')
      : syncStatus.kind === 'synced'
        ? t('components.native-chat.sidePanel.synced', 'Synced')
        : syncStatus.newTurns > 0
          ? t('components.native-chat.sidePanel.syncBehindTurns', '+{{n}} new', {
              n: syncStatus.newTurns
            })
          : t('components.native-chat.sidePanel.syncBehind', 'Updates ready')

  const syncTooltip =
    syncStatus.kind === 'behind'
      ? t(
          'components.native-chat.sidePanel.syncBehindTooltip',
          'Main chat has new context — it will sync automatically on your next message.'
        )
      : t(
          'components.native-chat.sidePanel.syncTooltip',
          'New turns from the main chat sync automatically on every side-panel message.'
        )

  const resetLabel = t('components.native-chat.sidePanel.reset', 'New side thread')
  const closeLabel = t('components.native-chat.sidePanel.close', 'Close')

  return (
    <aside
      aria-label={t('components.native-chat.sidePanel.title', 'Side chat')}
      data-native-chat-side-panel="true"
      onKeyDown={handleKeyDown}
      style={{ width }}
      className={cn(
        'relative flex h-full min-h-0 shrink-0 flex-col border-l border-chat-composer-border bg-chat-sheet [--chat-pane:var(--chat-sheet)]',
        '@max-[46rem]:absolute @max-[46rem]:inset-y-0 @max-[46rem]:right-0 @max-[46rem]:z-30 @max-[46rem]:max-w-[92%] @max-[46rem]:shadow-floating'
      )}
    >
      {onResizeWidth ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('components.native-chat.sidePanel.resize', 'Resize side chat panel')}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-primary/20"
        />
      ) : null}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-chat-composer-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <PanelRight className="size-3.5 shrink-0 text-chat-foreground-faint" />
          <span className="truncate text-xs font-medium text-chat-foreground-strong">
            {t('components.native-chat.sidePanel.title', 'Side chat')}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-3xs leading-none',
                  syncStatus.kind === 'behind'
                    ? 'border-primary/30 bg-primary/10 text-chat-foreground-strong'
                    : 'border-chat-composer-border bg-background/50 text-chat-foreground-faint'
                )}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    parentWorking
                      ? 'bg-annotation-highlight motion-safe:animate-pulse'
                      : syncStatus.kind === 'behind'
                        ? 'bg-primary'
                        : 'bg-workspace-status-review/80'
                  )}
                />
                {syncLabel}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {syncTooltip}
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={resetLabel}
                onClick={onReset}
              >
                <RotateCcw className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {resetLabel}
            </TooltipContent>
          </Tooltip>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
      {children}
    </aside>
  )
}

export function NativeChatSidePanel({
  sidePanel,
  parentTabId,
  worktreeId,
  target,
  agent,
  isVisible,
  imageRuntimeContext
}: {
  sidePanel: NativeChatSidePanelController
  parentTabId: string
  worktreeId: string | null
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  imageRuntimeContext: RuntimeFileOperationArgs | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const width = useSidePanelWidth()
  if (!sidePanel.open || !worktreeId) {
    return null
  }
  return (
    <NativeChatSidePanelShell
      width={width}
      syncStatus={sidePanel.syncStatus}
      parentWorking={sidePanel.parentWorking}
      onResizeWidth={setSidePanelWidth}
      onReset={sidePanel.reset}
      onClose={sidePanel.close}
    >
      {sidePanel.sideSessionId ? (
        <NativeChatSidePanelBody
          key={sidePanel.sideSessionId}
          sideSessionId={sidePanel.sideSessionId}
          parentTabId={parentTabId}
          worktreeId={worktreeId}
          target={target}
          agent={agent}
          isVisible={isVisible && sidePanel.open}
          imageRuntimeContext={imageRuntimeContext}
          composerRef={sidePanel.sideComposerRef}
          pendingQuote={sidePanel.pendingQuote}
          onConsumePendingQuote={sidePanel.consumePendingQuote}
          onMessageSent={sidePanel.markSynced}
        />
      ) : sidePanel.error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-xs text-destructive">{sidePanel.error}</p>
          <Button type="button" variant="outline" size="xs" onClick={sidePanel.retryCreate}>
            {t('components.native-chat.sidePanel.retry', 'Retry')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-chat-foreground-faint">
          <Loader2 className="size-3.5 motion-safe:animate-spin" />
          <span>{t('components.native-chat.sidePanel.opening', 'Opening side chat…')}</span>
        </div>
      )}
    </NativeChatSidePanelShell>
  )
}

export function NativeChatSidePanelFrame({
  sidePanel,
  pane,
  worktreeId,
  imageRuntimeContext,
  children
}: {
  sidePanel: NativeChatSidePanelController
  pane: { tabId: string; target: RuntimeClientTarget; agent: AgentType; isVisible: boolean }
  worktreeId: string | null
  imageRuntimeContext: RuntimeFileOperationArgs | null
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="relative flex h-full min-h-0 w-full [container-type:size]">
      {children}
      <NativeChatSidePanel
        sidePanel={sidePanel}
        parentTabId={pane.tabId}
        worktreeId={worktreeId}
        target={pane.target}
        agent={pane.agent}
        isVisible={pane.isVisible}
        imageRuntimeContext={imageRuntimeContext}
      />
    </div>
  )
}
