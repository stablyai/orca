import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { NATIVE_CHAT_NOTES_ERROR_ID } from '../NativeChatMediaNotesPanel'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { nativeChatFitOnlyPanZoom } from '../native-chat-media-viewport-keys'
import {
  formatNativeChatNoteTime,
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
  tabPlayer,
  src,
  editor,
  place,
  showPanel
}: {
  active: boolean
  tabPlayer?: HTMLMediaElement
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
  const onCaptureFailed = (result: Exclude<NativeChatVideoCaptureResult, 'held'>): void => {
    editor.setStatus({ kind: 'error', message: nativeChatVideoCaptureFailedText(t, result) })
    showPanel()
    requestAnimationFrame(() => document.getElementById(NATIVE_CHAT_NOTES_ERROR_ID)?.focus())
  }
  const player = useNativeChatVideoPlayer(active ? src : null, editor.editing?.time, tabPlayer)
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
  const frames = useNativeChatVideoFrames({
    video: player.videoRef,
    layer: layerRef,
    keepTimes,
    timeOnly: Boolean(tabPlayer)
  })
  // Said only once a capture takes long enough to notice: a quick one would just flicker the line.
  const capturingSlow = useNativeChatDelayedFlag(
    frames.capturing,
    NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS
  )
  const addingSlow = useNativeChatDelayedFlag(
    editor.locked,
    NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS
  )
  const noteTimes = useMemo(
    () => groupNativeChatNotesByFrame(notes).flatMap((group) => group[0]?.time ?? []),
    [notes]
  )
  // A capture moved the playhead well away from where it was: said while the video stays on that
  // frame. Ordinary files move it by under a frame, which isn't said.
  const [movedTo, setMovedTo] = useState<number | null>(null)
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
    const capture = await frames.ensure(at)
    // Where the playhead is now: the picture captured, at its own time, or, for a capture that
    // failed after moving it, wherever it was left. Said when that is far from where it was.
    const landed =
      capture.result === 'held' ? capture.time : nativeChatVideoNoteTime(video.currentTime)
    setMovedTo(Math.abs(landed - at) > NATIVE_CHAT_VIDEO_MOVE_NOTICE_S ? landed : null)
    if (capture.result === 'held') {
      latest.current.place(mark, capture.time)
    } else {
      latest.current.onCaptureFailed(capture.result)
    }
  }

  const placeOnFrame = (mark: NativeChatNoteMark): void => void placeOnFrameNow(mark)

  const loaded = useMemo<(NativeChatMediaLoaded & { src: string }) | null>(
    () =>
      active && src && player.size && !player.broken
        ? { src, size: player.size, frame: frames.frame, hold: frames.hold }
        : null,
    [active, frames.frame, frames.hold, player.broken, player.size, src]
  )

  /** The notes and the note being written that are on the frame shown. None while it plays: the
   *  recorded time trails the picture, so a mark could linger on frames it isn't on. */
  const onShownFrame = <T extends NativeChatMediaNote>(list: readonly T[]): T[] =>
    player.playing ? [] : list.filter((note) => nativeChatSameVideoFrame(note.time, player.time))

  const annotateReason = active ? nativeChatVideoAnnotateReason(t, player) : null
  const moved =
    movedTo !== null && !player.playing && nativeChatSameVideoFrame(player.time, movedTo)
      ? formatNativeChatNoteTime(movedTo, 1)
      : null
  return {
    player,
    annotateReason,
    /** What the viewer says under the video without hovering; null for an image. `shownScale`:
     *  the picture's on-screen pixels per video pixel. */
    notice: (annotating: boolean, shownScale: number): string | null =>
      active
        ? nativeChatVideoNotice(t, {
            annotateReason,
            annotating,
            capturing: capturingSlow,
            // Play and seek are refused meanwhile: this line says why, once it takes long enough.
            adding: addingSlow,
            moved,
            size: tabPlayer ? null : player.size,
            shownScale,
            devicePixelRatio: window.devicePixelRatio
          })
        : null,
    /** Space's Play/Pause, refused like the button while a note on this frame isn't added. */
    togglePlay: loaded ? (): void => void (canMove() && player.togglePlay()) : null,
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

/** How far, in seconds, a capture may move the playhead before the viewer says where it went. */
const NATIVE_CHAT_VIDEO_MOVE_NOTICE_S = 1

/** How long a capture runs before the viewer says it is capturing. */
export const NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS = 300

/** `on`, once it has stayed on for `delayMs`; off again as soon as it is. */
export function useNativeChatDelayedFlag(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!on) {
      return
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => {
      clearTimeout(timer)
      setShown(false)
    }
  }, [delayMs, on])
  return on && shown
}

/** Why a frame wasn't captured, and what helps: a failed read can be tried again; a full store
 *  can't take one more until the notes so far are added; a video that can't say which picture
 *  it shows here won't on a retry either, so that one doesn't say to retry. */
export function nativeChatVideoCaptureFailedText(
  t: Translate,
  result: Exclude<NativeChatVideoCaptureResult, 'held'>
): string {
  if (result === 'full') {
    return t(
      'components.native-chat.notes.captureFull',
      'No room for another frame. Close to add these notes, then open the video again for more.'
    )
  }
  if (result === 'unreadable') {
    return t('components.native-chat.notes.captureUnreadable', 'Can’t read the video at this time.')
  }
  return result === 'covered'
    ? t(
        'components.native-chat.notes.captureCovered',
        'Something is covering the frame. Move it away, then pin again.'
      )
    : t(
        'components.native-chat.notes.captureFailed',
        'Couldn’t capture this frame. Pin again to retry.'
      )
}

/** A frame shown with a long edge under this many device pixels is called small: its fine text
 *  may not read once sent. */
export const NATIVE_CHAT_VIDEO_SMALL_FRAME_EDGE = 1000

/** Whether the frame a note would be sent with is small: frames are read from the screen, so one
 *  shown smaller than the video is sent at the shown size. A video that is small itself isn't. */
export function nativeChatVideoFrameIsSmall(
  natural: { width: number; height: number },
  shownScale: number,
  devicePixelRatio: number
): boolean {
  const naturalEdge = Math.max(natural.width, natural.height)
  const shownEdge = naturalEdge * shownScale * (devicePixelRatio > 0 ? devicePixelRatio : 1)
  return shownEdge < NATIVE_CHAT_VIDEO_SMALL_FRAME_EDGE && shownEdge < naturalEdge
}

/** What the viewer says, seen without hovering, under a video: why notes can't be made on it, that
 *  a frame is being captured (so a click or key that waits for it isn't silently lost), that a
 *  capture moved to the picture shown, or, while annotating a small frame, that frames go at the
 *  shown size. */
export function nativeChatVideoNotice(
  t: Translate,
  {
    annotateReason,
    annotating,
    capturing = false,
    adding = false,
    moved = null,
    size,
    shownScale,
    devicePixelRatio
  }: {
    annotateReason: string | null
    annotating: boolean
    /** A frame is being read: playing, moving and placing wait for it, and say so. */
    capturing?: boolean
    /** The notes are being added to the message: the video holds still until they are. */
    adding?: boolean
    /** The time of the picture a capture moved the playhead to, when far from where it was. */
    moved?: string | null
    size: { width: number; height: number } | null
    shownScale: number
    devicePixelRatio: number
  }
): string | null {
  if (annotateReason) {
    return annotateReason
  }
  if (capturing) {
    return t('components.native-chat.notes.capturing', 'Capturing this frame…')
  }
  if (adding) {
    return t('components.native-chat.notes.addingNotes', 'Adding notes to the message…')
  }
  if (moved) {
    return t('components.native-chat.notes.movedToFrame', 'Showing the frame at {{time}}.', {
      time: moved
    })
  }
  return annotating && size && nativeChatVideoFrameIsSmall(size, shownScale, devicePixelRatio)
    ? t('components.native-chat.notes.smallFrame', 'Widen the window for a sharper frame.')
    : null
}

/** Why notes can't be made on this video; null when they can. */
export function nativeChatVideoAnnotateReason(
  t: Translate,
  player: { size: unknown; hasLength: boolean; seeksWhole: boolean }
): string | null {
  if (!player.size) {
    return null
  }
  if (!player.hasLength) {
    return t('components.native-chat.notes.noLength', 'Notes need a video with a known length.')
  }
  return player.seeksWhole
    ? null
    : t('components.native-chat.notes.notSeekable', 'Notes need a seekable video.')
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
