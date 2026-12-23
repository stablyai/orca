/**
 * Answers camera, microphone and speaker requests inside an extension offscreen document, as Chrome
 * does for an extension that holds no media grant. Runs as a page script, so it must stay
 * self-contained.
 */
export function installBrowserExtensionOffscreenMediaStub(): void {
  const define = (target: object, key: string, value: unknown): void => {
    Object.defineProperty(target, key, { value, configurable: true, writable: true })
  }
  const denied = (): Promise<never> =>
    Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
  const devices = globalThis.MediaDevices?.prototype
  if (devices) {
    define(devices, 'enumerateDevices', function enumerateDevices() {
      return Promise.resolve([])
    })
    for (const key of ['getUserMedia', 'getDisplayMedia', 'selectAudioOutput']) {
      if (key in devices) {
        define(devices, key, denied)
      }
    }
    // Watching for device changes re-runs the same permission check on every change.
    const addEventListener = EventTarget.prototype.addEventListener
    define(devices, 'addEventListener', function (this: EventTarget, ...args: unknown[]) {
      if (args[0] !== 'devicechange') {
        Reflect.apply(addEventListener, this, args)
      }
    })
    Object.defineProperty(devices, 'ondevicechange', {
      get: () => null,
      set: () => {},
      configurable: true
    })
  }
  for (const key of ['getUserMedia', 'webkitGetUserMedia']) {
    if (key in Navigator.prototype) {
      define(Navigator.prototype, key, (_constraints: unknown, _ok: unknown, fail: unknown) => {
        if (typeof fail === 'function') {
          fail(new DOMException('Permission denied', 'NotAllowedError'))
        }
      })
    }
  }
  // The default output needs no permission check; a named device does.
  for (const owner of [
    globalThis.HTMLMediaElement?.prototype,
    globalThis.AudioContext?.prototype
  ]) {
    const setSinkId: unknown = owner && Reflect.get(owner, 'setSinkId')
    if (owner && typeof setSinkId === 'function') {
      define(owner, 'setSinkId', function (this: object, ...args: unknown[]) {
        const sinkId = args[0]
        return typeof sinkId === 'string' && sinkId !== '' && sinkId !== 'default'
          ? denied()
          : Reflect.apply(setSinkId, this, args)
      })
    }
  }
}
