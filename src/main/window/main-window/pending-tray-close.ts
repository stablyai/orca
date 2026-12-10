const pendingCloses = new WeakMap<object, object>()

export function cancelPendingTrayClose(window: object): void {
  pendingCloses.delete(window)
}

export function requestTrayClose(options: {
  window: object
  probe: () => Promise<boolean>
  isDestroyed: () => boolean
  isEligible: () => boolean
  close: () => void
  hide: () => void
  minimize: () => void
}): void {
  const { window } = options
  if (pendingCloses.has(window)) {
    return
  }
  const attempt = {}
  pendingCloses.set(window, attempt)
  const finish = (available: boolean): void => {
    if (pendingCloses.get(window) !== attempt) {
      return
    }
    pendingCloses.delete(window)
    if (options.isDestroyed()) {
      return
    }
    if (!options.isEligible()) {
      options.close()
    } else if (available) {
      options.hide()
    } else {
      options.minimize()
    }
  }
  void options.probe().then(finish, () => finish(false))
}
