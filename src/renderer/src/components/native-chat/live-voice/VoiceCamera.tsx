import { useEffectEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { VoiceCameraRail } from './VoiceCameraRail'
import { VoiceCameraPreview } from './VoiceCameraPreview'
import { encodeVideoStill } from './encode-video-still'
import { Button } from '@/components/ui/button'

import { useTranslate } from '@/i18n/use-translate'
import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'

export function VoiceCamera({
  endButton,
  frame,
  send,
  cancel
}: {
  endButton?: React.RefObject<HTMLButtonElement | null>
  frame: FrameView
  send: (jpeg: string) => void
  cancel: () => void
}) {
  const t = useTranslate()
  const video = useRef<HTMLVideoElement>(null)
  const focus = useRef<HTMLButtonElement>(null)
  const open = useRef<HTMLButtonElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const generation = useRef(0)
  const [mode, setMode] = useState<'idle' | 'framing' | 'review' | 'denied' | 'error'>('idle')
  const [jpeg, setJpeg] = useState('')
  const [ready, setReady] = useState(false)
  const [spinner, setSpinner] = useState(false)
  const [live, setLive] = useState(false)
  const fromLive = useRef(false)
  const { phase } = frame
  const image = jpeg || frame.image
  const pending = phase === 'sending'
  const shared = phase === 'sent'
  function release() {
    generation.current++
    stream.current?.getTracks().forEach((track) => track.stop())
    stream.current = null
    if (video.current) {
      video.current.srcObject = null
    }
  }
  function discard(focus = true) {
    release()
    setReady(false)
    setJpeg('')
    setMode('idle')
    cancel()
    if (focus) {
      window.requestAnimationFrame(() => open.current?.focus())
    }
  }
  const dismiss = useEffectEvent(() => discard(!live))
  function openLive() {
    release()
    fromLive.current = true
    setReady(false)
    setJpeg('')
    setMode('idle')
    setLive(true)
  }
  const previous = useRef(phase)
  useLayoutEffect(() => {
    // The floating preview keeps focus on its own controls between shots.
    if (live) {
      previous.current = phase
      return
    }
    if (previous.current !== phase && (phase === 'sent' || phase === 'stopped')) {
      if (open.current?.disabled) {
        endButton?.current?.focus()
      } else {
        open.current?.focus()
      }
    } else if (
      mode === 'review' ||
      (mode === 'framing' && ready) ||
      (pending && previous.current !== 'sending') ||
      phase === 'failed'
    ) {
      focus.current?.focus()
    }
    previous.current = phase
  }, [mode, ready, pending, phase, endButton, live])
  useLayoutEffect(() => () => release(), [])
  useEffect(() => {
    if (!pending) {
      setSpinner(false)
      return
    }
    const timer = window.setTimeout(() => setSpinner(true), 200)
    return () => window.clearTimeout(timer)
  }, [pending])
  useEffect(() => {
    if (mode === 'idle' && !pending && !image) {
      return
    }
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-voice-preview]')) {
        return
      }
      if (e.key === 'Escape' && (mode !== 'idle' || pending || phase === 'failed')) {
        e.preventDefault()
        e.stopPropagation()
        dismiss()
      }
    }
    const hidden = () => {
      if (document.hidden) {
        dismiss()
      }
    }
    const timer = window.setTimeout(dismiss, pending ? 49000 : 45000)
    window.addEventListener('keydown', key, true)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [mode, pending, phase, image])
  async function start() {
    fromLive.current = false
    discard(false)
    const id = generation.current
    setMode('framing')
    try {
      const access = await window.api.developerPermissions.request({ id: 'camera' })
      if (id !== generation.current) {
        return
      }
      if (access.status !== 'granted') {
        setMode('denied')
        return
      }
      const media = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280 },
        audio: false
      })
      if (id !== generation.current || !video.current) {
        media.getTracks().forEach((track) => track.stop())
        return
      }
      stream.current = media
      video.current.srcObject = media
      await video.current.play()
      if (id === generation.current) {
        setReady(true)
      }
    } catch {
      if (id === generation.current) {
        release()
        setMode('error')
      }
    }
  }
  function capture() {
    const data = video.current && encodeVideoStill(video.current)
    if (!video.current?.videoWidth) {
      return
    }
    setMode(data ? 'review' : 'error')
    setJpeg(data ?? '')
    release()
  }
  return (
    <>
      <VoiceCameraRail
        frame={frame}
        spinner={spinner}
        pending={pending}
        open={open}
        focus={focus}
        start={() => void start()}
        discard={discard}
        idle={mode === 'idle'}
        live={live}
        toggleLive={() => (live ? setLive(false) : openLive())}
      />
      {live && (
        <VoiceCameraPreview
          frame={frame}
          send={send}
          close={() => setLive(false)}
          fail={(reason) => {
            setLive(false)
            setMode(reason)
          }}
        />
      )}
      {!live && (mode !== 'idle' || (image && !shared)) && (
        <div className="mt-2 space-y-2">
          {mode === 'framing' ? (
            <>
              <video
                hidden={!ready}
                ref={video}
                muted
                playsInline
                className="aspect-video w-full rounded-md border border-border bg-muted object-contain"
              />
              <p className="text-2xs text-muted-foreground">
                {!ready
                  ? t('components.native-chat.liveVoice.frame.starting', 'Starting camera…')
                  : t(
                      'components.native-chat.liveVoice.frame.cameraOn',
                      'Camera on · nothing is sent yet'
                    )}
              </p>
            </>
          ) : image ? (
            <>
              <img
                className={`aspect-video w-full rounded-md border border-border bg-muted object-contain ${pending ? 'opacity-60' : ''}`}
                alt={t('components.native-chat.liveVoice.frame.alt', 'Captured frame')}
                src={`data:image/jpeg;base64,${image}`}
              />
              {!pending && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'components.native-chat.liveVoice.frame.disclosure',
                    'Sends this photo to Codex.'
                  )}
                </p>
              )}
            </>
          ) : null}
          {(phase === 'failed' || mode === 'denied' || mode === 'error') && (
            <p role="alert" className="text-xs text-destructive">
              {mode === 'denied'
                ? t(
                    'components.native-chat.liveVoice.frame.denied',
                    'Allow camera access in macOS Privacy & Security, then try again.'
                  )
                : mode === 'error'
                  ? t(
                      'components.native-chat.liveVoice.frame.busy',
                      'Could not open the camera. Check that no other app is using it.'
                    )
                  : t(
                      'components.native-chat.liveVoice.frame.failed',
                      'Could not share the frame. Voice is still on.'
                    )}
            </p>
          )}
          {!pending && (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="xs" onClick={() => discard()}>
                {t('components.native-chat.liveVoice.cancel', 'Cancel')}
              </Button>
              {mode === 'denied' && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() =>
                    void window.api.developerPermissions.openSettings({ id: 'camera' })
                  }
                >
                  {t('components.native-chat.liveVoice.frame.settings', 'Open Settings')}
                </Button>
              )}
              {(mode === 'denied' || mode === 'error') && (
                <Button size="xs" onClick={() => (fromLive.current ? openLive() : void start())}>
                  {t('components.native-chat.liveVoice.frame.retry', 'Try again')}
                </Button>
              )}
              {mode === 'framing' ? (
                <Button ref={focus} size="xs" disabled={!ready} onClick={capture}>
                  {t('components.native-chat.liveVoice.frame.capture', 'Capture')}
                </Button>
              ) : (
                image && (
                  <>
                    <Button variant="ghost" size="xs" onClick={() => void start()}>
                      {t('components.native-chat.liveVoice.frame.retake', 'Retake')}
                    </Button>
                    <Button
                      size="xs"
                      ref={focus}
                      onClick={() => {
                        send(image)
                        setMode('idle')
                        setJpeg('')
                      }}
                    >
                      {phase === 'failed'
                        ? t('components.native-chat.liveVoice.frame.retry', 'Try again')
                        : t('components.native-chat.liveVoice.frame.send', 'Send frame')}
                    </Button>
                  </>
                )
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
