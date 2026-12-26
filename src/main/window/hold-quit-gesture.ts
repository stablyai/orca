import {
  isHoldQuitChord,
  type HoldQuitInput,
  type HoldQuitMode,
  type HoldQuitNotice
} from '../../shared/mac-hold-quit'

export type HoldQuitWatchEvent = 'watching' | 'held' | 'released' | 'unavailable'

type GestureDependencies = {
  getMode: () => HoldQuitMode
  isBusy: () => boolean
  isFocused: () => boolean
  isRecording: () => boolean
  quit: () => void
  notice: (notice: HoldQuitNotice) => void
  watch: (code: string, emit: (event: HoldQuitWatchEvent) => void) => () => void
}

export class HoldQuitGesture {
  private pending: { code: string; stop: () => void } | null = null
  private completed = false
  private hintTimer: ReturnType<typeof setTimeout> | null = null
  private phase: HoldQuitNotice['phase'] = 'dismissed'
  private publishedAgentsWorking: boolean | undefined = undefined

  constructor(private readonly deps: GestureDependencies) {}

  input(input: HoldQuitInput): void {
    if (
      input.type === 'keyUp' &&
      (input.code === this.pending?.code ||
        input.key?.toLowerCase() === 'q' ||
        input.code?.startsWith('Meta') ||
        input.key === 'Meta' ||
        !input.meta)
    ) {
      this.completed = false
      if (this.pending) {
        this.release()
      }
      return
    }
    if (input.type !== 'keyDown') {
      return
    }
    if (!isHoldQuitChord(input)) {
      if (this.pending) {
        this.cancel()
      }
      return
    }
    const mode = this.deps.getMode()
    if (mode === 'off' || this.deps.isRecording() || !this.deps.isFocused()) {
      this.cancel()
      return
    }
    if (input.isAutoRepeat) {
      return
    }
    this.cancel()
    this.completed = false
    if (!this.requiresHold(mode)) {
      this.completed = true
      this.deps.quit()
      return
    }
    const pending = { code: input.code ?? 'KeyQ', stop: (): void => {} }
    this.pending = pending
    this.publish('starting')
    const stop = this.deps.watch(input.code ?? 'KeyQ', (event) => {
      if (this.pending !== pending || this.completed) {
        return
      }
      const currentMode = this.deps.getMode()
      if (currentMode === 'off' || !this.deps.isFocused() || this.deps.isRecording()) {
        this.cancel()
        return
      }
      if (event === 'watching') {
        if (this.requiresHold(currentMode)) {
          this.publish('holding')
        }
      } else if (event === 'held') {
        this.stopPending()
        this.completed = true
        this.dismiss()
        this.deps.quit()
      } else {
        this.release(event === 'unavailable' ? 'unavailable' : 'released')
      }
    })
    if (this.pending === pending) {
      pending.stop = stop
    } else {
      stop()
    }
  }

  refresh(): void {
    const mode = this.deps.getMode()
    if (mode === 'off' || this.deps.isRecording()) {
      this.cancel()
    } else if (!this.requiresHold(mode)) {
      this.dismiss()
    } else if (this.phase === 'starting' || this.phase === 'holding' || this.phase === 'released') {
      this.publish(this.phase)
    }
  }

  cancel(): void {
    this.stopPending()
    this.completed = false
    this.dismiss()
  }

  private requiresHold(mode = this.deps.getMode()): boolean {
    return mode === 'always' || (mode === 'while-working' && this.deps.isBusy())
  }

  private stopPending(): void {
    const pending = this.pending
    this.pending = null
    pending?.stop()
  }

  private release(phase: 'released' | 'unavailable' = 'released'): void {
    this.stopPending()
    if (!this.requiresHold()) {
      this.dismiss()
      return
    }
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer)
    }
    this.publish(phase)
    this.hintTimer = setTimeout(() => this.dismiss(), 2000)
  }

  private dismiss(): void {
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer)
    }
    this.hintTimer = null
    this.publish('dismissed')
  }

  private publish(phase: HoldQuitNotice['phase']): void {
    const agentsWorking =
      phase === 'starting' || phase === 'holding' || phase === 'released'
        ? this.deps.isBusy()
        : undefined
    if (phase === this.phase && agentsWorking === this.publishedAgentsWorking) {
      return
    }
    this.phase = phase
    this.publishedAgentsWorking = agentsWorking
    this.deps.notice(agentsWorking === undefined ? { phase } : { phase, agentsWorking })
  }
}
