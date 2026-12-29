// Where the picture sits in the viewer, which a frame capture waits on before reading the screen.

/** Marks the viewer's viewport: the box the picture is laid out in and clipped to. */
const NATIVE_CHAT_MEDIA_VIEWPORT_ATTRIBUTE = 'data-native-chat-media-viewport'

/** Whether the picture lies wholly inside the viewer's viewport. The picture is placed from the
 *  viewport's size as last measured, and a window resize or the notes panel opening reaches that
 *  size a frame or more after the viewport itself changed: until then the picture keeps its old
 *  place, which can run past the viewport's edge and under the notes panel. */
export function nativeChatPictureInViewport(layer: HTMLElement): boolean {
  const viewport = layer.closest(`[${NATIVE_CHAT_MEDIA_VIEWPORT_ATTRIBUTE}]`)
  if (!viewport) {
    return true
  }
  const box = layer.getBoundingClientRect()
  const view = viewport.getBoundingClientRect()
  // Half a pixel either way: a fitted picture's edges land on fractions.
  return (
    box.left >= view.left - 0.5 &&
    box.top >= view.top - 0.5 &&
    box.right <= view.right + 0.5 &&
    box.bottom <= view.bottom + 0.5
  )
}

/** How long a capture waits for the picture to take its place after the viewer changed size. */
const NATIVE_CHAT_PICTURE_SETTLE_TIMEOUT_MS = 1000

/** Resolves true once the picture is wholly inside the viewport, checked each frame; false if it
 *  isn't within `timeoutMs`. */
export async function nativeChatPictureSettled(
  layer: HTMLElement,
  timeoutMs: number = NATIVE_CHAT_PICTURE_SETTLE_TIMEOUT_MS
): Promise<boolean> {
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined
  // One deadline for the whole wait, kept by a timer: a window that draws no frames runs no
  // animation callbacks.
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve()
    }, timeoutMs)
  })
  try {
    while (!nativeChatPictureInViewport(layer)) {
      if (expired) {
        return false
      }
      await Promise.race([
        deadline,
        new Promise<void>((resolve) => {
          frame = requestAnimationFrame(() => resolve())
        })
      ])
    }
  } finally {
    clearTimeout(timer)
    // A frame still pending when the deadline ran out never runs.
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
    }
  }
  return true
}
