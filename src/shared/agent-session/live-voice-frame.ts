import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const photoStatus = lazyZodSchema(() =>
  z.object({
    token: z.string().uuid(),
    id: z.string().uuid().optional(),
    phase: z.enum(['sending', 'sent', 'failed', 'stopped']).optional()
  })
)
export type PhotoStatus = z.infer<typeof photoStatus>
export type FrameRequest =
  | { action: 'shareFrame'; token: string; consent: true; image: string }
  | { action: 'cancelFrame'; token: string }
export type FrameView = {
  phase: 'idle' | 'sending' | 'sent' | 'failed' | 'stopped'
  image?: string
}

export function voiceFrames(
  request: (params: FrameRequest) => Promise<{ photo?: PhotoStatus }>,
  update: (view: FrameView) => void
) {
  let active: string | undefined
  let status: PhotoStatus | undefined
  let image: string | undefined
  let closed = false
  let cancelling: Promise<void> | undefined
  let refreshed: (() => void) | undefined
  let waiting: object | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let phase: FrameView['phase'] = 'idle'
  function show(next: FrameView['phase']) {
    phase = next
    if (!closed && status) {
      update({ phase, image })
    }
  }
  function reset() {
    clearTimeout(timer)
    image = undefined
    active = undefined
    waiting = undefined
    show('idle')
  }
  function later(ms: number) {
    clearTimeout(timer)
    timer = setTimeout(reset, ms)
  }
  function cancel() {
    const token = active
    reset()
    if (token) {
      // The host may already have used the token up, so its reply carries the next one.
      cancelling = request({ action: 'cancelFrame', token })
        .then(
          ({ photo }) => observe(photo),
          // Unheard, so the token may be spent: hold the next photo for a fresh status.
          () => new Promise<void>((resolve) => (refreshed = resolve))
        )
        .then(() => {
          cancelling = undefined
        })
      show('stopped')
      later(5000)
    }
  }
  function observe(next?: PhotoStatus) {
    if (!next || closed) {
      return
    }
    const initial = !status
    status = next
    // The host refuses another photo while it is still sending one.
    if (next.phase !== 'sending') {
      refreshed?.()
    }
    if (initial) {
      show('idle')
    }
    if (!active || next.id !== active || !next.phase || phase === next.phase) {
      return
    }
    active = undefined
    if (next.phase === 'stopped') {
      image = undefined
    }
    later(next.phase === 'failed' ? 20000 : 5000)
    show(next.phase)
  }
  return {
    observe,
    cancel,
    close() {
      closed = true
      reset()
      refreshed?.()
    },
    async share(jpeg: string) {
      const usable = jpeg.length <= 512000 && jpeg.startsWith('/9j/')
      if (closed || active || waiting || !status || !usable) {
        return
      }
      clearTimeout(timer)
      if (cancelling) {
        // Claimed before the wait, so a second snap cannot be taken and then dropped.
        const claim = (waiting = {})
        image = jpeg
        show('sending')
        await cancelling
        if (waiting !== claim) {
          return
        }
        waiting = undefined
      }
      const token = status.token
      active = token
      image = jpeg
      show('sending')
      timer = setTimeout(cancel, 48000)
      try {
        const { photo } = await request({ action: 'shareFrame', token, consent: true, image: jpeg })
        if (active === token && phase === 'sending') {
          if (photo?.id !== token) {
            throw new Error('Stale frame')
          }
          observe(photo)
        }
      } catch {
        if (active !== token) {
          return
        }
        cancel()
      }
    }
  }
}
