import { UnsafeIdleSnapshotError } from '../emulation/headless-emulator-snapshot'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
import {
  computeSuspendTimerDelayMs,
  dequeuePacedSuspend,
  enqueuePacedSuspend
} from './idle-emulator-suspend-pacer'
import {
  EXITED_SESSION_IDLE_SUSPEND_MS,
  captureSuspendedCheckpointSteps,
  evaluateCanSuspend,
  normalizeIdleSuspendMs,
  type SuspendedEmulatorCheckpoint
} from './suspended-emulator-checkpoint'

const MAX_DEFERRED_SUSPEND_RETRIES = 5

type IdleEmulatorSuspendOptions = {
  delayMs: number | null | undefined
  getResident: () => HeadlessEmulator | null
  getGeneration: (() => number) | undefined
  canSuspend: () => boolean
  commit: (emulator: HeadlessEmulator, checkpoint: SuspendedEmulatorCheckpoint) => void
}

export class IdleEmulatorSuspend {
  private delayMs: number | null
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastActivityAt: number | null = null
  private deferredRetries = 0
  private revision = 0

  constructor(private readonly options: IdleEmulatorSuspendOptions) {
    this.delayMs = normalizeIdleSuspendMs(options.delayMs)
  }

  noteActivity(): void {
    this.cancelCapture()
    this.lastActivityAt = Date.now()
    this.deferredRetries = 0
    this.arm()
  }

  notePreconditionChanged(): void {
    this.cancelCapture()
    this.deferredRetries = 0
    this.arm()
  }

  noteSessionExited(): void {
    if (this.delayMs === null) {
      return
    }
    this.deferredRetries = 0
    if (this.delayMs > EXITED_SESSION_IDLE_SUSPEND_MS) {
      this.delayMs = EXITED_SESSION_IDLE_SUSPEND_MS
      this.cancel()
      this.arm()
    }
  }

  private cancelCapture(): void {
    this.revision += 1
    dequeuePacedSuspend(this)
  }

  cancel(): void {
    this.cancelCapture()
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  disable(): void {
    this.delayMs = null
    this.cancel()
  }

  arm(delayOverrideMs?: number): void {
    if (this.timer !== null || this.delayMs === null || !this.options.getResident()) {
      return
    }
    const delay = computeSuspendTimerDelayMs(this.delayMs, delayOverrideMs)
    this.lastActivityAt = null
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.delayMs === null) {
        return
      }
      const remaining =
        this.lastActivityAt === null
          ? 0
          : this.delayMs - Math.max(0, Date.now() - this.lastActivityAt)
      if (remaining > 0) {
        this.arm(remaining)
      } else {
        enqueuePacedSuspend(this)
      }
    }, delay)
    this.timer.unref?.()
  }

  private admit(emulator: HeadlessEmulator): boolean {
    const verdict = evaluateCanSuspend(this.options.canSuspend, emulator)
    if (verdict === 'disable') {
      this.disable()
    } else if (verdict === 'defer' && this.deferredRetries < MAX_DEFERRED_SUSPEND_RETRIES) {
      this.deferredRetries += 1
      this.arm()
    }
    return verdict === 'allow'
  }

  private commit(emulator: HeadlessEmulator, checkpoint: SuspendedEmulatorCheckpoint): boolean {
    this.deferredRetries = 0
    this.options.commit(emulator, checkpoint)
    return true
  }

  private captureFailed(error: unknown): false {
    // A repaint or resize may make the next idle capture safe.
    if (!(error instanceof UnsafeIdleSnapshotError)) {
      this.disable()
    }
    return false
  }

  suspendNow(): boolean {
    const emulator = this.options.getResident()
    if (!emulator || !this.admit(emulator)) {
      return false
    }
    this.cancel()
    try {
      const capture = captureSuspendedCheckpointSteps(emulator)
      let step = capture.next()
      while (!step.done) {
        step = capture.next()
      }
      return this.commit(emulator, step.value)
    } catch (error) {
      return this.captureFailed(error)
    }
  }

  runPacedSuspend(): void | Promise<void> {
    const emulator = this.options.getResident()
    if (emulator && this.admit(emulator)) {
      return this.suspendIncrementally(emulator)
    }
  }

  private async suspendIncrementally(emulator: HeadlessEmulator): Promise<void> {
    const { getGeneration } = this.options
    const revision = this.revision
    const generation = getGeneration?.()
    const isCurrent = (): boolean => {
      if (this.revision !== revision || this.options.getResident() !== emulator) {
        return false
      }
      if (getGeneration?.() !== generation) {
        this.arm()
        return false
      }
      return true
    }
    try {
      const capture = captureSuspendedCheckpointSteps(emulator)
      while (isCurrent()) {
        const step = capture.next()
        if (step.done) {
          if (isCurrent() && this.admit(emulator)) {
            this.commit(emulator, step.value)
          }
          return
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    } catch (error) {
      this.captureFailed(error)
    }
  }
}
