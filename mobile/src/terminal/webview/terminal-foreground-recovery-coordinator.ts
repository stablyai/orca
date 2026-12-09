import type { TerminalResumeState } from '../session/streaming/terminal-stream-resume'

export type TerminalRecoveryBufferMode = 'repaint-only' | 'replay' | 'full-snapshot'

export type TerminalForegroundRecoveryIntent = {
  readonly handle: string
  readonly routeScope: string
  bufferMode: TerminalRecoveryBufferMode
  subscribeSeq: number | null
  streamId: unknown
  documentGeneration: number | null
  scheduled: boolean
}

export class TerminalForegroundRecoveryCoordinator {
  private readonly intents = new Map<string, TerminalForegroundRecoveryIntent>()

  getIntent(handle: string): TerminalForegroundRecoveryIntent | undefined {
    return this.intents.get(handle)
  }

  hasPendingIntents(routeScope?: string): boolean {
    for (const intent of this.intents.values()) {
      if (routeScope === undefined || intent.routeScope === routeScope) {
        return true
      }
    }
    return false
  }

  pendingHandles(routeScope?: string): string[] {
    const handles: string[] = []
    for (const intent of this.intents.values()) {
      if (routeScope === undefined || intent.routeScope === routeScope) {
        handles.push(intent.handle)
      }
    }
    return handles
  }

  armIntent(
    handle: string,
    routeScope: string,
    bufferMode: Exclude<TerminalRecoveryBufferMode, 'repaint-only'>
  ): TerminalForegroundRecoveryIntent {
    const existing = this.intents.get(handle)
    const effectiveMode =
      existing && existing.routeScope === routeScope && existing.bufferMode === 'full-snapshot'
        ? 'full-snapshot'
        : bufferMode
    const intent: TerminalForegroundRecoveryIntent = {
      handle,
      routeScope,
      bufferMode: effectiveMode,
      subscribeSeq: null,
      streamId: undefined,
      documentGeneration: null,
      scheduled: false
    }
    this.intents.set(handle, intent)
    return intent
  }

  bindStream(handle: string, subscribeSeq: number, streamId: unknown): void {
    const intent = this.intents.get(handle)
    if (!intent) {
      return
    }
    intent.subscribeSeq = subscribeSeq
    intent.streamId = streamId
    intent.scheduled = false
  }

  bindDocumentGeneration(handle: string, streamId: unknown, generation: number): void {
    const intent = this.intents.get(handle)
    if (!intent) {
      return
    }
    intent.streamId = streamId
    intent.documentGeneration = generation
  }

  requiresReplayEnd(handle: string): boolean {
    return this.intents.get(handle)?.bufferMode === 'replay'
  }

  escalateToFullSnapshot(handle: string, terminalResume: TerminalResumeState): void {
    const intent = this.intents.get(handle)
    terminalResume.forget(handle)
    if (!intent) {
      return
    }
    intent.bufferMode = 'full-snapshot'
    intent.streamId = undefined
    intent.documentGeneration = null
    intent.scheduled = false
  }

  confirmSnapshotCommitted(handle: string, streamId: unknown, generation: number): boolean {
    const intent = this.intents.get(handle)
    if (!intent) {
      return false
    }
    if (
      (intent.streamId !== undefined && intent.streamId !== streamId) ||
      intent.documentGeneration !== generation
    ) {
      return false
    }
    this.intents.delete(handle)
    return true
  }

  confirmReplayCommitted(handle: string, streamId: unknown): boolean {
    const intent = this.intents.get(handle)
    if (!intent || intent.bufferMode !== 'replay' || intent.streamId !== streamId) {
      return false
    }
    this.intents.delete(handle)
    return true
  }

  onStreamEndedBeforeCommit(handle: string, terminalResume: TerminalResumeState): void {
    const intent = this.intents.get(handle)
    if (!intent) {
      return
    }
    intent.scheduled = false
    intent.streamId = undefined
    intent.documentGeneration = null
    if (intent.bufferMode === 'replay') {
      intent.bufferMode = 'full-snapshot'
      terminalResume.forget(handle)
    }
  }

  cancelHandle(handle: string, terminalResume?: TerminalResumeState): boolean {
    const deleted = this.intents.delete(handle)
    if (deleted) {
      terminalResume?.setCatchingUp(handle, false)
    }
    return deleted
  }

  syncRouteScope(routeScope: string, terminalResume?: TerminalResumeState): void {
    for (const [handle, intent] of Array.from(this.intents.entries())) {
      if (intent.routeScope !== routeScope) {
        this.intents.delete(handle)
        terminalResume?.setCatchingUp(handle, false)
      }
    }
  }

  clear(terminalResume?: TerminalResumeState): void {
    for (const handle of Array.from(this.intents.keys())) {
      this.intents.delete(handle)
      terminalResume?.setCatchingUp(handle, false)
    }
  }
}
