import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  nativeChatSameVideoFrame,
  nativeChatVideoHasLength,
  nativeChatVideoSeeksWhole
} from './native-chat-video-frames'
import {
  moveNativeChatVideo,
  nativeChatVideoPictures,
  seekNativeChatVideo,
  stopFollowingNativeChatVideoPictures
} from './native-chat-video-picture'

export const NATIVE_CHAT_VIDEO_SPEEDS: readonly number[] = [1, 1.5, 2, 0.5]

type PlayerState = {
  time: number
  duration: number
  playing: boolean
  speed: number
  /** The video's natural size, once its metadata is in. */
  size: { width: number; height: number } | null
  hasLength: boolean
  /** It can be moved to any time in it, which notes need. */
  seeksWhole: boolean
  broken: boolean
}

const INITIAL: PlayerState = {
  time: 0,
  duration: 0,
  playing: false,
  speed: 1,
  size: null,
  hasLength: false,
  seeksWhole: false,
  broken: false
}

/** A video element's playback for the notes viewer: its time, length, size and speed, and the
 *  element's own events. `focusTime`, the time of a note being opened, moves the video there. */
export function useNativeChatVideoPlayer(
  src: string | null,
  focusTime: number | undefined,
  tabPlayer?: HTMLMediaElement
) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  // The element whose pictures are followed, which stops being followed with the viewer.
  const followed = useRef<HTMLVideoElement | null>(null)
  useEffect(
    () => () => {
      if (followed.current) {
        stopFollowingNativeChatVideoPictures(followed.current)
        followed.current = null
      }
    },
    []
  )
  const [state, setState] = useState<PlayerState & { src: string | null }>({ ...INITIAL, src })
  // A new source starts over: nothing of the last one's size or length applies.
  const current = state.src === src ? state : { ...INITIAL, src }
  if (state.src !== src) {
    setState(current)
  }
  const update = useCallback(
    (video: HTMLVideoElement, patch: Partial<PlayerState> = {}): void =>
      setState((previous) => ({
        ...previous,
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        hasLength: nativeChatVideoHasLength(video),
        seeksWhole: nativeChatVideoSeeksWhole(video),
        ...patch
      })),
    []
  )

  useEffect(() => {
    const player = videoRef.current
    return () => {
      if (!tabPlayer || !player || player.readyState < 1) {
        return
      }
      player.pause()
      tabPlayer.playbackRate = player.playbackRate
      if (Number.isFinite(tabPlayer.duration) && tabPlayer.currentTime !== player.currentTime) {
        tabPlayer.currentTime = player.currentTime
      }
    }
  }, [tabPlayer])

  // Opening a note on another frame moves the video there.
  useEffect(() => {
    const video = videoRef.current
    if (
      focusTime === undefined ||
      !video ||
      !nativeChatVideoHasLength(video) ||
      nativeChatSameVideoFrame(video.currentTime, focusTime)
    ) {
      return
    }
    video.pause()
    void seekNativeChatVideo(video, focusTime).catch(() => undefined)
  }, [focusTime])

  const videoProps = useMemo(
    () => ({
      onLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => {
        const video = event.currentTarget
        if (tabPlayer) {
          video.volume = tabPlayer.volume
          video.muted = tabPlayer.muted
          video.playbackRate = tabPlayer.playbackRate
          if (nativeChatVideoHasLength(video) && tabPlayer.currentTime > 0) {
            moveNativeChatVideo(video, tabPlayer.currentTime)
          }
        }
        update(video, {
          speed: video.playbackRate,
          size:
            video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight } : null,
          broken: video.videoWidth === 0
        })
      },
      // From its first picture on, the pictures it shows are followed, so a capture can label a
      // frame with the time of the picture on screen rather than the time it was moved to.
      onLoadedData: (event: React.SyntheticEvent<HTMLVideoElement>) => {
        followed.current = event.currentTarget
        nativeChatVideoPictures(event.currentTarget)
      },
      onDurationChange: (event: React.SyntheticEvent<HTMLVideoElement>) =>
        update(event.currentTarget),
      onTimeUpdate: (event: React.SyntheticEvent<HTMLVideoElement>) => update(event.currentTarget),
      // The seekable range can grow as the file is read.
      onProgress: (event: React.SyntheticEvent<HTMLVideoElement>) => update(event.currentTarget),
      onSeeked: (event: React.SyntheticEvent<HTMLVideoElement>) => update(event.currentTarget),
      onPlay: (event: React.SyntheticEvent<HTMLVideoElement>) =>
        update(event.currentTarget, { playing: true }),
      onPause: (event: React.SyntheticEvent<HTMLVideoElement>) =>
        update(event.currentTarget, { playing: false }),
      onError: () => setState((previous) => ({ ...previous, broken: true }))
    }),
    [update, tabPlayer]
  )

  const actions = useMemo(
    () => ({
      pause: (): void => videoRef.current?.pause(),
      togglePlay: (): void => {
        const video = videoRef.current
        if (!video) {
          return
        }
        if (!video.paused) {
          video.pause()
          return
        }
        // Playing an ended video starts it over from 0: a seek like the transport's, fenced the
        // same way so no picture from the end is taken for one after it.
        if (video.ended) {
          moveNativeChatVideo(video, 0)
        }
        void video.play().catch(() => undefined)
      },
      seek: (time: number): void => {
        const video = videoRef.current
        if (video && nativeChatVideoHasLength(video)) {
          // Fenced, so a picture shown before the seek is never taken for the one after it.
          moveNativeChatVideo(video, time)
        }
      },
      cycleSpeed: (): void => {
        const video = videoRef.current
        if (!video) {
          return
        }
        // The element's rate is the speed in effect; the next one is set there and then shown.
        const at = NATIVE_CHAT_VIDEO_SPEEDS.indexOf(video.playbackRate)
        const speed = NATIVE_CHAT_VIDEO_SPEEDS[(at + 1) % NATIVE_CHAT_VIDEO_SPEEDS.length]!
        video.playbackRate = speed
        setState((previous) => ({ ...previous, speed }))
      }
    }),
    []
  )

  return { videoRef, ...current, videoProps, ...actions }
}

export type NativeChatVideoPlayer = ReturnType<typeof useNativeChatVideoPlayer>
