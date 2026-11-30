import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  providerTimelineLiveText,
  type ProviderTimelineStream
} from './provider-timeline-text-stream'

/** A provider timeline ignores `shown`, so shown and hidden viewer groups read the same rows: each
 *  stream is read once per publication window and its row handed to every group that takes it. */
export class ProviderTimelineWindowReads {
  private reads: Map<
    ProviderTimelineStream,
    { epoch: string; items: AgentJournalRenderItem[] }
  > | null = null

  constructor(private readonly snapshot: (streamId: string) => { text: string } | null) {}

  read(
    streams: Iterable<ProviderTimelineStream>,
    epoch: string,
    takes?: (itemId: string) => boolean
  ): AgentJournalRenderItem[] {
    if (!this.reads) {
      this.reads = new Map()
      queueMicrotask(() => (this.reads = null))
    }
    const reads = this.reads
    return [...streams].flatMap((stream) => {
      const itemId = stream.committed?.placement.itemId
      if (itemId !== undefined && takes?.(itemId) === false) {
        return []
      }
      const read = reads.get(stream)
      if (read?.epoch === epoch) {
        return read.items
      }
      const items = providerTimelineLiveText(stream, epoch, () => this.snapshot(stream.id))
      reads.set(stream, { epoch, items })
      return items
    })
  }
}
