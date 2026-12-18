import type { EmulatorSessionInfo } from '../emulator-types'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import type { AndroidCommandRunner } from './android-command-runner'
import {
  androidStreamSessionInfo,
  type AndroidStreamHandle,
  type StartAndroidStream
} from './android-stream-session-starter'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'

export type AndroidStreamControllerDeps = {
  runner: AndroidCommandRunner
  sdk: () => AndroidSdkPaths
  ensureJar: () => Promise<string>
  startStreamSession: StartAndroidStream
  maxSize: number
}

// Deduplicate starts so racing attaches cannot launch competing scrcpy servers.
export class AndroidStreamController {
  private readonly handles = new Map<string, AndroidStreamHandle>()
  private readonly starts = new Map<string, Promise<EmulatorSessionInfo>>()

  constructor(private readonly deps: AndroidStreamControllerDeps) {}

  async start(serial: string): Promise<EmulatorSessionInfo> {
    const inFlight = this.starts.get(serial)
    if (inFlight) {
      return inFlight
    }
    const start = this.begin(serial)
    this.starts.set(serial, start)
    try {
      return await start
    } finally {
      this.starts.delete(serial)
    }
  }

  private async begin(serial: string): Promise<EmulatorSessionInfo> {
    if (this.handles.has(serial) && scrcpyVideoRegistry.has(serial)) {
      return androidStreamSessionInfo(serial)
    }
    await this.closeHandle(serial)
    const jarPath = await this.deps.ensureJar()
    const { info, handle } = await this.deps.startStreamSession({
      runner: this.deps.runner,
      sdk: this.deps.sdk(),
      serial,
      jarPath,
      maxSize: this.deps.maxSize
    })
    this.handles.set(serial, handle)
    return info
  }

  async stop(serial: string): Promise<void> {
    const pending = this.starts.get(serial)
    if (pending) {
      await pending.catch(() => {})
    }
    await this.closeHandle(serial)
  }

  private async closeHandle(serial: string) {
    const handle = this.handles.get(serial)
    if (handle) {
      try {
        await handle.close()
      } finally {
        if (this.handles.get(serial) === handle) {
          this.handles.delete(serial)
        }
      }
    }
  }
}
