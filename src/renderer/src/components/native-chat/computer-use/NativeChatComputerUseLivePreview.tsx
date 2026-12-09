import { useState } from 'react'
import { useAppStore } from '@/store'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatComputerUseStrip } from './NativeChatComputerUseStrip'
import {
  clampComputerUsePreviewPosition,
  COMPUTER_USE_PREVIEW_WIDTH,
  NativeChatComputerUsePreview,
  type ComputerUsePreviewPosition
} from './NativeChatComputerUsePreview'
import { useComputerUseLiveFrames, useComputerUseTurnTarget } from './use-computer-use-live-preview'
import { useComputerUsePreviewPlacement } from './computer-use-preview-placement'

const PREVIEW_INSET = 16
// Below the chat's header row, so the panel opens beside the transcript rather than over the tabs.
const PREVIEW_TOP_OFFSET = 56

function openComputerUseSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'computer-use', repoId: null })
  openSettingsPage()
}

/** Opens beside the top-right corner of the chat the toggle sits in. */
function initialPosition(toggle: Element): ComputerUsePreviewPosition {
  const chat = toggle.closest('[data-native-chat-root]')?.getBoundingClientRect()
  return {
    x: (chat?.right ?? window.innerWidth) - COMPUTER_USE_PREVIEW_WIDTH - PREVIEW_INSET,
    y: (chat?.top ?? 0) + PREVIEW_TOP_OFFSET
  }
}

/** Offers a live preview of the window a local chat's agent is using through computer use. */
export function NativeChatComputerUseLivePreview(props: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'isVisible'>
  chat: { isWorking: boolean; workingStartedAt: number | null | undefined }
}): React.JSX.Element | null {
  const { sessionId, isVisible } = props.pane
  // A remote chat's agent acts on its host's screen, which this machine cannot show.
  const local = props.pane.target.kind === 'local'
  const turnTarget = useComputerUseTurnTarget({
    sessionId,
    enabled: local && props.chat.isWorking && isVisible,
    workingStartedAt: props.chat.workingStartedAt
  })
  const windowVisible = useWindowStreamVisible()
  const [placed, setPlacement] = useComputerUsePreviewPlacement(sessionId)
  const position = placed?.open ? placed.position : null
  const active = position !== null && isVisible && windowVisible && Boolean(turnTarget)
  // Each new run starts without frames, so a frame from before a pause never shows as live.
  const [run, setRun] = useState({ active, epoch: 0 })
  if (run.active !== active) {
    setRun({ active, epoch: active ? run.epoch + 1 : run.epoch })
  }
  const view = useComputerUseLiveFrames({
    sessionId,
    runKey: `${sessionId}:${run.epoch}`,
    active
  })
  if (!local) {
    return null
  }
  const place = (next: ComputerUsePreviewPosition, open: boolean): void =>
    setPlacement({ position: clampComputerUsePreviewPosition(next), open })
  return (
    <>
      {turnTarget ? (
        <NativeChatComputerUseStrip
          // The open preview polls faster, so it names a new window first.
          target={active && view.target ? view.target : turnTarget}
          previewOpen={position !== null}
          onToggle={(toggle) =>
            // Reopening returns the panel to where the person last left it.
            place(placed?.position ?? initialPosition(toggle), position === null)
          }
        />
      ) : null}
      {position !== null && isVisible ? (
        <NativeChatComputerUsePreview
          view={view}
          fallbackTarget={turnTarget ?? null}
          ended={turnTarget === null}
          position={position}
          onMove={(next) => place(next, true)}
          onClose={() => place(position, false)}
          onOpenPermissionSettings={openComputerUseSettings}
        />
      ) : null}
    </>
  )
}
