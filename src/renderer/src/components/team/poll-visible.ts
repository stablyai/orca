// Only one request per view. A pending long poll can finish while hidden.
export function pollVisible(next: () => Promise<number | null>) {
  let disposed = false
  let reading = false
  let timer: ReturnType<typeof setTimeout> | undefined
  async function read() {
    if (reading || document.hidden || disposed) {
      return
    }
    reading = true
    const wait = await next()
    reading = false
    if (wait === null) {
      dispose()
    } else if (!disposed && !document.hidden) {
      timer = setTimeout(() => void read(), wait)
    }
  }
  function changed() {
    clearTimeout(timer)
    void read()
  }
  function dispose() {
    disposed = true
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', changed)
  }
  document.addEventListener('visibilitychange', changed)
  void read()
  return dispose
}
