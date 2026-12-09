import type {
  ComputerLivePreviewState,
  ComputerLivePreviewTarget,
  ComputerLivePreviewUnavailableReason
} from '../../../../../shared/computer/computer-live-preview-types'

export type ComputerUseLiveFrame = {
  /** The target revision these pixels belong to. */
  revision: number
  src: string
  width: number
  height: number
}

export type ComputerUseLivePreviewView = {
  target: ComputerLivePreviewTarget | null
  /** Only ever a frame of `target`'s current revision. */
  frame: ComputerUseLiveFrame | null
  status: 'connecting' | 'live' | 'switching' | 'unavailable' | 'idle' | 'failed'
  reason: ComputerLivePreviewUnavailableReason | null
  /** A frame request has been outstanding long enough that the shown frame may be behind. */
  waiting: boolean
}

export const INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW: ComputerUseLivePreviewView = {
  target: null,
  frame: null,
  status: 'connecting',
  reason: null,
  waiting: false
}

/** Folds one host answer (null when the request failed) into what the preview shows. */
export function nextComputerUseLivePreviewView(
  previous: ComputerUseLivePreviewView,
  answer: ComputerLivePreviewState | null
): ComputerUseLivePreviewView {
  if (answer === null) {
    return { ...previous, frame: null, status: 'failed', reason: null, waiting: false }
  }
  if (answer.state === 'idle') {
    return { ...previous, frame: null, status: 'idle', reason: null, waiting: false }
  }
  if (answer.state === 'unavailable') {
    return {
      target: answer.target,
      frame: null,
      status: 'unavailable',
      reason: answer.reason,
      waiting: false
    }
  }
  const { target, frame } = answer
  if (frame) {
    return {
      target,
      frame: {
        revision: target.revision,
        src: `data:image/${frame.format};base64,${frame.data}`,
        width: frame.width,
        height: frame.height
      },
      status: 'live',
      reason: null,
      waiting: false
    }
  }
  // No pixels this time (the host was busy, or the target just moved): keep only this target's frame.
  const kept = previous.frame?.revision === target.revision ? previous.frame : null
  const moved = previous.target !== null && previous.target.revision !== target.revision
  return {
    target,
    frame: kept,
    status: kept ? 'live' : moved ? 'switching' : 'connecting',
    reason: null,
    waiting: false
  }
}
