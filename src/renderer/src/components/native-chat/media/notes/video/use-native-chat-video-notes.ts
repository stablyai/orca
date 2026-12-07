import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { NATIVE_CHAT_NOTES_ERROR_ID } from '../NativeChatMediaNotesPanel'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { nativeChatFitOnlyPanZoom } from '../native-chat-media-viewport-keys'
import {
  groupNativeChatNotesByFrame,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from '../native-chat-media-notes'
import type { NativeChatMediaLoaded } from '../native-chat-notes-handoff'
import type { NativeChatNotesEditor } from '../use-native-chat-notes-editor'
import { nativeChatSameVideoFrame, nativeChatVideoNoteTime } from './native-chat-video-frames'
import {
  useNativeChatVideoFrames,
  type NativeChatVideoCaptureResult
} from './use-native-chat-video-frames'
import { useNativeChatVideoPlayer } from './use-native-chat-video-player'

/** A video in the notes viewer: its playback, the clean frames its notes are drawn on, and the
 *  rules that keep each note on its own frame. Inert while `active` is false (an image). */
export function useNativeChatVideoNotes({
  active,
  src,
  editor,
  place,
  showPanel
}: {
  active: boolean
  src: string | null
  editor: NativeChatNotesEditor
  /** Starts a note on `mark` at `time` (the viewer's own placing). */
  place: (mark: NativeChatNoteMark, time: number) => void
  /** Brings the notes panel back, for something the user must see or answer there. */
  showPanel: () => void
}) {
  const t = useTranslate()
  // Playing or seeking was refused: the note on this frame is asked about where it is.
  const onMoveRefused = (): void => {
    showPanel()
    editor.setConfirm({ reason: 'replace' })
  }
  // A failed capture is said where the notes are: the panel open and the error focused.
  const onCaptureFailed = (_result: Exclude<NativeChatVideoCaptureResult, 'held'>): void => {
    editor.setStatus({
      kind: 'error',
      message: t(
        'components.native-chat.notes.captureFailed',
        'Couldn’t capture this frame. Try again.'
      )
    })
    showPanel()
    requestAnimationFrame(() => document.getElementById(NATIVE_CHAT_NOTES_ERROR_ID)?.focus())
  }
  const player = useNativeChatVideoPlayer(active ? src : null, editor.editing?.time)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const { notes, pending, historyTimes } = editor
  // The frames notes are on, a note still being written and notes Undo or Redo can bring back
  // included, are never let go.
  const keepTimes = useMemo(
    () => [
      ...[...notes, ...(pending ? [pending] : [])].flatMap((note) =>
        note.time === undefined ? [] : [note.time]
      ),
      ...historyTimes
    ],
    [historyTimes, notes, pending]
  )
  const frames = useNativeChatVideoFrames({ video: player.videoRef, layer: layerRef, keepTimes })
  const noteTimes = useMemo(
    () => groupNativeChatNotesByFrame(notes).flatMap((group) => group[0]?.time ?? []),
    [notes]
  )
  const latest = useRef({ editor, place, onCaptureFailed })
  useLayoutEffect(() => {
    latest.current = { editor, place, onCaptureFailed }
  })

  /** Whether the video may play or move now. A note being written is on the frame shown: words in
   *  it must be added or discarded first; an empty one, or one just being read, closes. */
  const canMove = (): boolean => {
    if (frames.capturing || editor.locked) {
      return false
    }
    if (editor.hasUnadded) {
      onMoveRefused()
      return false
    }
    if (editor.pending || editor.editing) {
      editor.closeEditor()
    }
    return true
  }

  /** A mark on the frame shown: the video pauses, and the frame is captured clean before the note
   *  starts, unless it is already held. */
  const placeOnFrameNow = async (mark: NativeChatNoteMark): Promise<void> => {
    const video = player.videoRef.current
    if (!video || frames.capturing) {
      return
    }
    video.pause()
    const at = nativeChatVideoNoteTime(video.currentTime)
    // A note with words waits to be added first: placing asks, and nothing is captured meanwhile.
    if (latest.current.editor.hasUnadded || latest.current.editor.locked) {
      latest.current.place(mark, at)
      return
    }
    const result = await frames.ensure(at)
    if (result === 'held') {
      latest.current.place(mark, at)
    } else {
      latest.current.onCaptureFailed(result)
    }
  }

  const placeOnFrame = (mark: NativeChatNoteMark): void => void placeOnFrameNow(mark)

  const loaded = useMemo<(NativeChatMediaLoaded & { src: string }) | null>(
    () =>
      active && src && player.size && !player.broken
        ? { src, size: player.size, frame: frames.frame }
        : null,
    [active, frames.frame, player.broken, player.size, src]
  )

  /** The notes and the note being written that are on the frame shown. None while it plays: the
   *  recorded time trails the picture, so a mark could linger on frames it isn't on. */
  const onShownFrame = <T extends NativeChatMediaNote>(list: readonly T[]): T[] =>
    player.playing ? [] : list.filter((note) => nativeChatSameVideoFrame(note.time, player.time))

  return {
    player,
    annotateReason: active ? nativeChatVideoAnnotateReason(t, player) : null,
    capturing: frames.capturing,
    /** What the picture needs to show the video and its marks. */
    picture: {
      videoRef: player.videoRef,
      videoProps: player.videoProps,
      layerRef,
      capturing: frames.capturing,
      onShownFrame
    },
    loaded,
    noteTimes,
    canMove,
    placeOnFrame,
    onShownFrame
  }
}

/** Why notes can't be made on this video; null when they can. */
export function nativeChatVideoAnnotateReason(
  t: Translate,
  player: { size: unknown; hasLength: boolean }
): string | null {
  return player.size && !player.hasLength
    ? t('components.native-chat.notes.noLength', 'Notes need a video with a known length.')
    : null
}

/** While a video is annotated it is paused and fitted, with zoom off: notes go on the whole frame
 *  shown, since that frame is captured as shown. */
export function useNativeChatVideoAnnotatingStill(
  annotating: boolean,
  panZoom: PanZoomViewport,
  player: { pause: () => void }
): {
  panZoom: PanZoomViewport
  /** Wheel and pinch reach the viewport only while zoom is on. */
  onWheelCapture: ((event: React.WheelEvent) => void) | undefined
  zoomLockedReason: string | null
} {
  const t = useTranslate()
  const { fit } = panZoom
  const { pause } = player
  useEffect(() => {
    if (annotating) {
      fit()
      pause()
    }
  }, [annotating, fit, pause])
  return annotating
    ? {
        panZoom: nativeChatFitOnlyPanZoom(panZoom),
        onWheelCapture: (event) => event.stopPropagation(),
        zoomLockedReason: t(
          'components.native-chat.notes.zoomWhileAnnotating',
          'Notes go on the whole frame'
        )
      }
    : { panZoom, onWheelCapture: undefined, zoomLockedReason: null }
}
