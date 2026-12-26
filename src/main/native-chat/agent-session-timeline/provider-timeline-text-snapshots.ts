import {
  defaultStreamedTextCheckpointSchedule,
  StreamedTextCheckpointTracker
} from '../agent-session-wire/journal-ingress/streamed-text-checkpoint-gate'
import { AGENT_SESSION_DELTA_COALESCE_MS } from '../agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import { ProviderTimelinePlan, type ProviderTimelineSink } from './provider-timeline-plan'
import type { ProviderTimelineStream } from './provider-timeline-text-stream'

/** Snapshot providers already own the whole text. Publish their latest value on the delta cadence. */
export class ProviderTimelineTextSnapshots {
  readonly checkpoints: StreamedTextCheckpointTracker
  private cancelWindow?: () => void

  constructor(
    private readonly deps: {
      sink: ProviderTimelineSink
      schedule?: typeof defaultStreamedTextCheckpointSchedule
      coalesceMs?: number
    },
    private readonly get: (id: string) => ProviderTimelineStream | undefined,
    private readonly save: (
      plan: ProviderTimelinePlan,
      stream: ProviderTimelineStream,
      text: string
    ) => void
  ) {
    this.checkpoints = new StreamedTextCheckpointTracker({
      schedule: deps.schedule,
      onDue: (id) => this.checkpoint(id)
    })
  }

  plan(plan: ProviderTimelinePlan, stream: ProviderTimelineStream, text: string): void {
    if (stream.snapshot === undefined) {
      // New or corrected base. Save even an empty replacement before any later event.
      stream.snapshot = text
      this.save(plan, stream, text)
      return
    }
    if (text === stream.snapshot) {
      return
    }
    plan.onAdmitted(() => {
      stream.snapshot = text
      this.publishOnWindow()
    })
    if (this.checkpoints.shouldPersist(stream.id, text.length)) {
      this.save(plan, stream, text)
    }
  }

  dispose(): void {
    this.cancelWindow?.()
    this.checkpoints.dispose()
  }

  private publishOnWindow(): void {
    const schedule = this.deps.schedule ?? defaultStreamedTextCheckpointSchedule
    this.cancelWindow ??= schedule(() => {
      this.cancelWindow = undefined
      const result = this.deps.sink.publishLiveText?.()
      if (result?.accepted === false && result.reason === 'backpressure') {
        this.publishOnWindow()
      }
    }, this.deps.coalesceMs ?? AGENT_SESSION_DELTA_COALESCE_MS)
  }

  private checkpoint(id: string): void {
    const stream = this.get(id)
    if (
      !stream ||
      stream.closing ||
      stream.stoppedIn !== null ||
      stream.snapshot === undefined ||
      stream.snapshot.length === stream.queuedLength ||
      !this.checkpoints.shouldPersist(id, stream.snapshot.length)
    ) {
      return
    }
    const plan = new ProviderTimelinePlan()
    this.save(plan, stream, stream.snapshot)
    const result = plan.submit(this.deps.sink)
    if (!result.accepted && result.reason === 'backpressure') {
      void this.deps.sink.written?.().then((written) => {
        if (written.ok) {
          this.checkpoint(id)
        }
      })
    }
  }
}
