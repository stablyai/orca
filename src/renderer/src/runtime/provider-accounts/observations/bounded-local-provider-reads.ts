export const LOCAL_ACCOUNTS_READ_TIMEOUT_MS = 15_000

export function createBoundedLocalReads() {
  const timers = new Set<number>()
  const bounded = <T>(request: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer)
        reject(new Error('Timed out waiting for local provider accounts.'))
      }, LOCAL_ACCOUNTS_READ_TIMEOUT_MS)
      timers.add(timer)
      void request.then(
        (value) => {
          window.clearTimeout(timer)
          timers.delete(timer)
          resolve(value)
        },
        (error: unknown) => {
          window.clearTimeout(timer)
          timers.delete(timer)
          reject(error)
        }
      )
    })
  const close = () => {
    for (const timer of timers) {
      window.clearTimeout(timer)
    }
    timers.clear()
  }
  return { bounded, close }
}
