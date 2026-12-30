// Read local-main or paired-server frames under this window’s IDs; positions settle that source main’s apply replies.

import type { AppState } from '@/store/types'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  beginLayoutFramePositions,
  clearLayoutFrameResync,
  endLayoutFramePositions,
  layoutFramePositionKey,
  noteLayoutFrameEpoch,
  noteLayoutFramePosition,
  setLayoutFrameRedraw
} from './layout-frame-position'
import { subscribeRuntimeLayout, type RuntimeLayoutStreamStatus } from './runtime-layout-client'
import { framesDrawWorkspace } from './workspace-layout-frame-drawn-workspaces'

/** Whose layout stream a sync shows, and which of the window's workspaces it draws. */
export type LayoutFrameSource = {
  target: RuntimeClientTarget
  /** Optional stream position key (defaults to layoutFramePositionKey(target)). */
  positionKey?: string
  /** Optional layout.subscribe params (e.g. { environmentId } for desktop-main paired fanout). */
  subscribeParams?: { workspaces?: 'all' | string[]; environmentId?: string }
  draws: (state: AppState) => (key: string) => boolean
  /** Which workspaces are this source's, drawn or not; defaults to `draws`. */
  owns?: (state: AppState) => (key: string) => boolean
  /** Tabs this window draws that the source's frames never carry: every build keeps them as drawn. */
  heldTabs?: HeldDrawnTabs
  /** Frames under this window's ids; the local stream's already are. */
  translate?: (frame: WorkspaceLayoutChangeFrame) => WorkspaceLayoutChangeFrame
  onFlushed?: (keys: readonly string[]) => void
  /** The files of tabs a workspace's frames brought since its last flush; null before its first. */
  arrivingFiles?: (key: string) => readonly string[] | null
  onStatus?: (status: RuntimeLayoutStreamStatus) => void
  /** False where main never sends `pty:exit` (the Activity window holds no terminal): a closed tab retires once main clears its working agents. */
  receivesTerminalExits?: false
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
  const key = source.positionKey ?? layoutFramePositionKey(source.target)
  const local = source.target.kind === 'local' && !source.subscribeParams?.environmentId
  let open = true
  let resyncStream: (() => void) | undefined
  const onStall = (): void => {
    resyncStream?.()
  }
  beginLayoutFramePositions(key, onStall)
  const stream = subscribeRuntimeLayout(
    source.target,
    source.subscribeParams ?? {},
    (frame) => {
      noteLayoutFrameEpoch(
        frame.type === 'snapshot' || frame.type === 'records' ? frame.epoch : undefined,
        key,
        frame.type === 'snapshot' ? frame.sourceRuntimeId : undefined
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
        beginLayoutFramePositions(key, resyncStream ? onStall : undefined)
        onOpen(true)
      } else if (status.state !== 'connecting' && status.state !== 'live') {
        open = false
        endLayoutFramePositions(key)
        onOpen(false)
      }
      source.onStatus?.(status)
    },
    // After flush, check store before releasing replies: held tabs can still show the window’s tree.
    (seq, isSnapshot) =>
      queueMicrotask(
        () => open && noteLayoutFramePosition(seq, key, isSnapshot ? { snapshot: true } : undefined)
      )
  )
  resyncStream = stream.resync
    ? () => stream.resync?.(new Error('layout stream stalled'))
    : undefined
  if (!resyncStream) {
    clearLayoutFrameResync(key, onStall)
  }
  setLayoutFrameRedraw(key, stream.redraw)
  return {
    close: () => {
      clearLayoutFrameResync(key, onStall)
      stream.close()
      // A closed server stream sends no more frames: replies waiting on it show now.
      if (!local && open) {
        open = false
        endLayoutFramePositions(key)
      }
    }
  }
}
