const clippedCaptureTails = new WeakMap<object, Promise<void>>()

export type ClippedCaptureSequence<T> = {
  target: object
  isSettled: () => boolean
  sendProbe: () => Promise<unknown> | null
  sendCapture: () => Promise<T> | null
  onProbeStarted?: () => void
  onCaptureStarted?: () => void
  onResult: (result: T) => void
  onError: (error: unknown) => void
}

/**
 * Serializes clipped CDP captures per target until each native capture promise settles — even if
 * the caller's outer timeout already fired — so overlapping clipped captures never leave page
 * emulation applied.
 */
export function runSerializedClippedCapture<T>(seq: ClippedCaptureSequence<T>): void {
  let releaseTurn!: () => void
  const turnDone = new Promise<void>((resolve) => {
    releaseTurn = resolve
  })
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    releaseTurn()
  }
  const prior = clippedCaptureTails.get(seq.target) ?? Promise.resolve()
  const tail = prior.then(() => turnDone)
  clippedCaptureTails.set(seq.target, tail)
  void tail.finally(() => {
    if (clippedCaptureTails.get(seq.target) === tail) {
      clippedCaptureTails.delete(seq.target)
    }
  })

  const startCapture = (): void => {
    if (seq.isSettled()) {
      release()
      return
    }
    let capturePromise: Promise<T> | null
    try {
      seq.onCaptureStarted?.()
      capturePromise = seq.sendCapture()
    } catch (error) {
      release()
      seq.onError(error)
      return
    }
    if (!capturePromise) {
      release()
      return
    }
    capturePromise.then(seq.onResult, seq.onError)
    void capturePromise.then(release, release)
  }

  void prior.then(() => {
    if (seq.isSettled()) {
      release()
      return
    }
    let probePromise: Promise<unknown> | null
    try {
      probePromise = seq.sendProbe()
    } catch (error) {
      release()
      seq.onError(error)
      return
    }
    if (!probePromise) {
      release()
      return
    }
    try {
      seq.onProbeStarted?.()
    } catch (error) {
      void probePromise.then(release, release)
      seq.onError(error)
      return
    }
    void probePromise.then(startCapture, startCapture)
  })
}
