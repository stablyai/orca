import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ClaudeArtifactPanelOrigin } from '@/store/slices/ui/claude-artifact-panel-slice'
import {
  ClaudeArtifactPanel,
  type ClaudeArtifactPanelLayout
} from '../../../claude-artifact-panel/ClaudeArtifactPanel'
import { useNativeChatTabOwnerWorktreeId } from '../../pane/ownership/use-native-chat-tab-owner'
import { useWorktreeRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { NativeChatClaudeArtifactHostContext } from './native-chat-claude-artifact-host'

// Below this the chat and the panel can't both be read, so the panel takes the whole view.
const SIDE_BY_SIDE_MIN_WIDTH = 720
const MIN_PANEL_WIDTH = 360
const MIN_CHAT_WIDTH = 360
// Shared by every chat in this window so a resized panel opens at the same width next time.
let preferredPanelWidth: number | null = null

export function claudeArtifactPanelLayoutFor(width: number): ClaudeArtifactPanelLayout {
  return width >= SIDE_BY_SIDE_MIN_WIDTH ? 'side' : 'full'
}

export function clampClaudeArtifactPanelWidth(width: number, containerWidth: number): number {
  return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(width, containerWidth - MIN_CHAT_WIDTH)))
}

function ResizeHandle({ onResize }: { onResize: (deltaX: number) => void }) {
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('auto.components.claudeArtifacts.panel.resize', 'Resize artifact panel')}
      className={cn(
        'group relative z-10 -mx-1 flex w-2 shrink-0 cursor-col-resize justify-center touch-none',
        dragging && 'bg-ring/10'
      )}
      onPointerDown={(event) => {
        event.preventDefault()
        const handle = event.currentTarget
        handle.setPointerCapture?.(event.pointerId)
        setDragging(true)
        let lastX = event.clientX
        const move = (next: PointerEvent): void => {
          onResize(next.clientX - lastX)
          lastX = next.clientX
        }
        const end = (): void => {
          setDragging(false)
          handle.removeEventListener('pointermove', move)
          handle.removeEventListener('pointerup', end)
          handle.removeEventListener('pointercancel', end)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
      }}
    >
      <div
        className={cn(
          'h-full w-px bg-border transition-colors group-hover:bg-ring/50',
          dragging && 'bg-ring'
        )}
      />
    </div>
  )
}

/** A chat with the Claude artifact it opened beside it, or over it when the chat is narrow
 *  (phones use this same web build). The chat stays mounted behind a full-view panel. */
export function NativeChatClaudeArtifactSplit({
  target,
  hostKey,
  children
}: {
  /** The chat's host; a terminal-backed chat leaves it to its workspace's owner. */
  target?: RuntimeClientTarget
  /** The chat's tab; the panel opens beside the chat whose card opened it. */
  hostKey: string
  children: ReactNode
}): React.JSX.Element {
  const worktreeId = useNativeChatTabOwnerWorktreeId(hostKey)
  const worktreeTarget = useWorktreeRuntimeTarget(target ? null : worktreeId)
  const resolved = target ?? worktreeTarget
  const environmentId = resolved?.kind === 'environment' ? resolved.environmentId : null
  const origin = useMemo<ClaudeArtifactPanelOrigin>(
    () => ({
      target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      hostKey,
      worktreeId
    }),
    [environmentId, hostKey, worktreeId]
  )
  const panel = useAppStoreKey('claudeArtifactPanel', (claudeArtifactPanel) =>
    claudeArtifactPanel.recordId !== null && claudeArtifactPanel.origin?.hostKey === hostKey
      ? claudeArtifactPanel
      : null
  )
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [panelWidth, setPanelWidth] = useState<number | null>(preferredPanelWidth)
  const open = panel !== null
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!open || !box || typeof ResizeObserver === 'undefined') {
      return
    }
    setContainerWidth(box.clientWidth)
    const observer = new ResizeObserver(([entry]) => {
      setContainerWidth(entry?.contentRect.width ?? box.clientWidth)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [open])
  const layout = claudeArtifactPanelLayoutFor(containerWidth)
  const width = clampClaudeArtifactPanelWidth(panelWidth ?? containerWidth / 2, containerWidth)
  const close = (): void => useAppStore.getState().closeClaudeArtifactPanel()
  const panelView =
    panel && panel.recordId ? (
      <ClaudeArtifactPanel
        recordId={panel.recordId}
        versionId={panel.versionId}
        origin={panel.origin}
        layout={layout}
        onClose={close}
      />
    ) : null
  return (
    <NativeChatClaudeArtifactHostContext.Provider value={origin}>
      <div ref={boxRef} className="relative flex size-full min-h-0 min-w-0">
        <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
        {panelView && layout === 'side' ? (
          <>
            <ResizeHandle
              onResize={(deltaX) => {
                const next = clampClaudeArtifactPanelWidth(width - deltaX, containerWidth)
                preferredPanelWidth = next
                setPanelWidth(next)
              }}
            />
            <div
              className="flex min-h-0 shrink-0 border-l border-border"
              style={{ width }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !event.defaultPrevented) {
                  close()
                }
              }}
            >
              {panelView}
            </div>
          </>
        ) : null}
        {panelView && layout === 'full' ? (
          <div className="absolute inset-0 z-30 flex min-h-0">{panelView}</div>
        ) : null}
      </div>
    </NativeChatClaudeArtifactHostContext.Provider>
  )
}
