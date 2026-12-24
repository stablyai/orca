import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GripHorizontal, SwitchCamera, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'
import { encodeVideoStill } from './encode-video-still'
import { voiceFrameStatus } from './voice-frame-status'

const EDGE = 8
const STEP = 24

/** A movable in-app camera. Each Snap and Send shares exactly one still; nothing else leaves it. */
export function VoiceCameraPreview({
  frame,
  send,
  close,
  fail
}: {
  frame: FrameView
  send: (jpeg: string) => void
  close: () => void
  fail: (reason: 'denied' | 'error') => void
}) {
  const t = useTranslate()
  const panel = useRef<HTMLDivElement>(null)
  const snap = useRef<HTMLButtonElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null)
  const [cameras, setCameras] = useState<string[]>([])
  const [camera, setCamera] = useState('')
  const [ready, setReady] = useState(false)
  const failed = useEffectEvent(fail)
  const dismiss = useEffectEvent(close)

  // The panel sits outside the popover, where Tab from its opener cannot reach.
  useEffect(() => {
    const opener = document.activeElement
    snap.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && document.activeElement === document.body) {
        opener.focus()
      }
    }
  }, [])

  useEffect(() => {
    let released = false
    let stream: MediaStream | null = null
    const element = video.current
    const stop = () => stream?.getTracks().forEach((track) => track.stop())
    setReady(false)
    void (async () => {
      try {
        const access = await window.api.developerPermissions.request({ id: 'camera' })
        if (released) {
          return
        }
        if (access.status !== 'granted') {
          failed('denied')
          return
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, ...(camera ? { deviceId: { exact: camera } } : {}) },
          audio: false
        })
        if (released || !element) {
          stop()
          return
        }
        const track = stream.getVideoTracks()[0]
        if (track) {
          track.onended = () => failed('error')
        }
        element.srcObject = stream
        await element.play()
        const devices = (await navigator.mediaDevices.enumerateDevices?.()) ?? []
        if (!released) {
          setCameras(devices.filter((d) => d.kind === 'videoinput').map((d) => d.deviceId))
          setReady(true)
        }
      } catch {
        if (!released) {
          failed('error')
        }
      }
    })()
    return () => {
      released = true
      stop()
      if (element) {
        element.srcObject = null
      }
    }
  }, [camera])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        event.target instanceof Node &&
        panel.current?.contains(event.target)
      ) {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  function move(x: number, y: number) {
    const box = panel.current
    if (!box) {
      return
    }
    setPosition({
      x: Math.max(EDGE, Math.min(x, window.innerWidth - box.offsetWidth - EDGE)),
      y: Math.max(EDGE, Math.min(y, window.innerHeight - box.offsetHeight - EDGE))
    })
  }
  const refit = useEffectEvent(() => {
    if (position) {
      move(position.x, position.y)
    }
  })
  useLayoutEffect(() => {
    window.addEventListener('resize', refit)
    return () => window.removeEventListener('resize', refit)
  }, [])

  const unavailable = !ready || frame.phase === 'sending'
  const title = t('components.native-chat.liveVoice.frame.livePreview', 'Live camera')
  const status = !ready
    ? t('components.native-chat.liveVoice.frame.starting', 'Starting camera…')
    : frame.phase === 'failed'
      ? t(
          'components.native-chat.liveVoice.frame.failed',
          'Could not share the frame. Voice is still on.'
        )
      : (voiceFrameStatus(t, frame.phase) ??
        t('components.native-chat.liveVoice.frame.liveHint', 'Snap sends a photo to Codex'))

  return createPortal(
    <div
      ref={panel}
      data-voice-preview=""
      role="group"
      aria-label={title}
      // Titlebar drag regions would otherwise swallow clicks on the panel.
      className={`fixed z-[60] [-webkit-app-region:no-drag] w-64 rounded-md border border-border bg-popover text-popover-foreground shadow-floating ${position ? '' : 'right-4 bottom-12'}`}
      style={position ? { left: position.x, top: position.y } : undefined}
    >
      <div className="flex items-center gap-1 p-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mr-auto cursor-move touch-none"
          aria-label={t(
            'components.native-chat.liveVoice.frame.movePreview',
            'Move camera preview'
          )}
          onPointerDown={(event) => {
            const box = panel.current?.getBoundingClientRect()
            if (box) {
              drag.current = { x: event.clientX - box.left, y: event.clientY - box.top }
              event.currentTarget.setPointerCapture(event.pointerId)
            }
          }}
          onPointerMove={(event) => {
            if (drag.current) {
              move(event.clientX - drag.current.x, event.clientY - drag.current.y)
            }
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onKeyDown={(event) => {
            const box = panel.current?.getBoundingClientRect()
            const step = {
              ArrowLeft: [-STEP, 0],
              ArrowRight: [STEP, 0],
              ArrowUp: [0, -STEP],
              ArrowDown: [0, STEP]
            }[event.key]
            if (box && step) {
              event.preventDefault()
              move(box.left + step[0], box.top + step[1])
            }
          }}
        >
          <GripHorizontal className="size-3.5" />
          {title}
        </Button>
        {cameras.length > 1 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('components.native-chat.liveVoice.frame.flip', 'Flip camera')}
            disabled={!ready}
            onClick={() => {
              const source = video.current?.srcObject
              const current =
                camera ||
                (source instanceof MediaStream
                  ? source.getVideoTracks()[0]?.getSettings().deviceId
                  : undefined) ||
                cameras[0]
              setCamera(cameras[(cameras.indexOf(current) + 1) % cameras.length])
            }}
          >
            <SwitchCamera className="size-3.5" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t(
            'components.native-chat.liveVoice.frame.closePreview',
            'Close camera preview'
          )}
          onClick={close}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <video
        ref={video}
        muted
        playsInline
        className="aspect-video w-full bg-muted object-contain"
      />
      <div className="space-y-2 p-2">
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
        {/* aria-disabled keeps focus on the button between repeat shots. */}
        <Button
          ref={snap}
          type="button"
          size="xs"
          className="w-full"
          aria-disabled={unavailable}
          onClick={() => {
            if (unavailable || !video.current) {
              return
            }
            const jpeg = encodeVideoStill(video.current)
            if (jpeg) {
              send(jpeg)
            } else {
              fail('error')
            }
          }}
        >
          {t('components.native-chat.liveVoice.frame.snap', 'Snap and Send')}
        </Button>
      </div>
    </div>,
    document.body
  )
}
