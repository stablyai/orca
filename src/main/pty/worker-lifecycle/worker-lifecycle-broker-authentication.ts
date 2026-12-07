import type { WorkerLifecycleProcessPin } from './worker-lifecycle-native-protocol'

export function createWorkerLifecycleBrokerAuthentication(options: {
  isClosed(): boolean
  close(): void
  onAuthenticated(pin: WorkerLifecycleProcessPin): Promise<void>
}) {
  let pin: WorkerLifecycleProcessPin | undefined
  let completed = false
  return {
    get completed() {
      return completed && !options.isClosed()
    },
    receive(candidate: WorkerLifecycleProcessPin): void {
      if (pin) {
        if (pin.pid !== candidate.pid || pin.version !== candidate.version) {
          options.close()
        }
        return
      }
      pin = candidate
      void Promise.resolve()
        .then(() => {
          if (options.isClosed()) {
            throw new Error('Worker lifecycle authentication was cancelled.')
          }
          return options.onAuthenticated(candidate)
        })
        .then(() => {
          completed = !options.isClosed()
        })
        .catch(options.close)
    }
  }
}
