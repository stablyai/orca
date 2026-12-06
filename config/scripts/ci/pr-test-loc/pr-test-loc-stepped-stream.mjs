// Byte streams that deliver one chunk per pull, so error-body reads can be observed step by step.
// One pull per step; highWaterMark 0 so nothing is read ahead of the reader.
export function steppedStream(steps) {
  const stats = { cancelled: false }
  const stream = new ReadableStream(
    {
      pull(controller) {
        const step = steps.shift()
        if (step == null) {
          controller.close()
          return
        }
        step(controller)
      },
      cancel() {
        stats.cancelled = true
      }
    },
    { highWaterMark: 0 }
  )
  return { stats, stream, response: new Response(stream, { status: 403 }) }
}

export const bytesOf = (text) => new TextEncoder().encode(text)
export const enqueue = (text) => (controller) => controller.enqueue(bytesOf(text))
