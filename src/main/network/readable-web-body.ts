import type { Readable } from 'node:stream'

export const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

// Pull-driven so an unread body keeps backpressure on the source stream.
export function toWebBody(response: Readable, onCancel?: () => void): ReadableStream<Uint8Array> {
  const chunks: AsyncIterator<Uint8Array> = response[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) {
        controller.close()
      } else {
        controller.enqueue(value)
      }
    },
    cancel() {
      // Destroy directly: iterator return() would queue behind a pending read on a stalled body.
      response.destroy()
      onCancel?.()
    }
  })
}
