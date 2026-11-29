// Read local-main or paired-server frames under this window’s IDs; positions settle that source main’s apply replies.

import type { AppState } from '@/store/types'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  beginLayoutFramePositions,
  endLayoutFramePositions,
  layoutFramePositionKey,
  noteLayoutFrameEpoch,
  noteLayoutFramePosition
} from './layout-frame-position'
import { subscribeRuntimeLayout, type RuntimeLayoutStreamStatus } from './runtime-layout-client'
import { framesDrawWorkspace } from './workspace-layout-frame-drawn-workspaces'

/** Whose layout stream a sync shows, and which of the window's workspaces it draws. */
export type LayoutFrameSource = {
  target: RuntimeClientTarget
  draws: (state: AppState) => (key: string) => boolean
  /** Workspaces it does not draw whose terminal rows still show (a server's unopened ones), and
   *  each time that set changes. */
  lists?: {
    workspaces: (state: AppState) => (key: string) => boolean
    onChange: (keys: ReadonlySet<string>) => void
  }
  /** Tabs this window draws that the source's frames never carry: every build keeps them as drawn. */
  heldTabs?: HeldDrawnTabs
  /** Frames under this window's ids; the local stream's already are. */
  translate?: (frame: WorkspaceLayoutChangeFrame) => WorkspaceLayoutChangeFrame
  onStatus?: (status: RuntimeLayoutStreamStatus) => void
}

export const LOCAL_LAYOUT_FRAMES: LayoutFrameSource = {
  target: { kind: 'local' },
  draws: framesDrawWorkspace
}

/** `onOpen(false)` once no frame will come, `onOpen(true)` when a lost stream reopens. */
export function openLayoutFrameStream(
  source: LayoutFrameSource,
  receive: (frame: WorkspaceLayoutChangeFrame) => void,
  onOpen: (open: boolean) => void
): { close: () => void } {
  const key = layoutFramePositionKey(source.target)
  const local = source.target.kind === 'local'
  let open = true
  beginLayoutFramePositions(key)
  const stream = subscribeRuntimeLayout(
    source.target,
    {},
    (frame) => {
      noteLayoutFrameEpoch(
        frame.type === 'snapshot' || frame.type === 'records' ? frame.epoch : undefined,
        key
      )
      receive(source.translate ? source.translate(frame) : frame)
    },
    (status) => {
      if (status.state === 'lost' || status.state === 'refused') {
        console.warn('[layout-owner] layout stream stopped:', status)
      }
      if (status.state === 'connecting' && !open) {
        // The stream reopens after a loss; replies wait for its frames again.
        open = true
        beginLayoutFramePositions(key)
        onOpen(true)
      } else if (status.state !== 'connecting' && status.state !== 'live') {
        open = false
        endLayoutFramePositions(key)
        onOpen(false)
      }
      source.onStatus?.(status)
    },
    // After flush, check store before releasing replies: held tabs can still show the window’s tree.
    (seq) => queueMicrotask(() => open && noteLayoutFramePosition(seq, key))
  )
  return {
    close: () => {
      stream.close()
      // A closed server stream sends no more frames: replies waiting on it show now.
      if (!local && open) {
        open = false
        endLayoutFramePositions(key)
      }
    }
  }
}
