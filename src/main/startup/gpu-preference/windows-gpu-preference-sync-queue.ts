/** Serializes Windows GPU registry syncs; kept free of process-host so restart paths can drain it cheaply. */

let tail: Promise<void> = Promise.resolve()

/** Runs after every earlier sync; failures are logged, never thrown. */
export function enqueueGpuPreferenceRegistrySync(task: () => Promise<void>): Promise<void> {
  tail = tail.then(task).catch((error: unknown) => {
    console.warn('[gpu-preference] Could not update the Windows graphics preference:', error)
  })
  return tail
}

/** Resolves once no sync is pending, or after timeoutMs so a hung reg.exe cannot block a restart. */
export function waitForGpuPreferenceRegistrySync(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    const waitForIdle = (): void => {
      const observed = tail
      void observed.then(() => {
        if (tail === observed) {
          clearTimeout(timer)
          resolve()
        } else {
          waitForIdle()
        }
      })
    }
    waitForIdle()
  })
}
