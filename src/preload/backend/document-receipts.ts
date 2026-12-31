import type { BackendStreamFrame } from '#shared/backend/backend-terminal-port-contract'

export function documentReceipts(send: (frame: BackendStreamFrame) => void) {
  let confirmed = 0
  let received = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function dispose(): void {
    clearTimeout(timer)
    timer = undefined
  }
  function flush(): void {
    dispose()
    confirmed = received
    send({ t: 'receipt', c: 'runtime:received', p: confirmed })
  }
  return {
    dispose,
    received(bytes: number) {
      received = bytes
      if (received - confirmed >= 256 * 1024) {
        flush()
      } else {
        timer ??= setTimeout(flush, 50)
      }
    }
  }
}
