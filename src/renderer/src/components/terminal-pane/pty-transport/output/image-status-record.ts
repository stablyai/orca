import {
  createAgentStatusOscProcessor,
  type ProcessedAgentStatusChunk
} from '../../../../../../shared/agent-status/transport/agent-status-osc'

export const STATUS_RECORD_START = '\x1b]9999;'
// eslint-disable-next-line no-control-regex -- terminal control sequences
const RECORD_END = /\x07|\x1b\\/
const MAX_RECORD_CHARS = 64 * 1024

/** Whether the app keeps `escape` back until more output shows if it is a status record. */
export function mayStartStatusRecord(escape: string): boolean {
  return escape.startsWith(STATUS_RECORD_START) || STATUS_RECORD_START.startsWith(escape)
}

/** Reads the status record that an image ended in the middle of; its rest is in the output that continues the image. */
export class ImageStatusRecord {
  private record = ''
  private nextSeq: number | undefined

  noteImage(escapeTail = '', seq: number | undefined): void {
    this.record = mayStartStatusRecord(escapeTail) && seq !== undefined ? escapeTail : ''
    this.nextSeq = seq
  }

  /** Text in place of output that the image shows can repeat its escape, and then the usual reader has the start. */
  noteStandIn(text: string): void {
    if (text.endsWith(this.record)) {
      this.record = ''
    }
  }

  readRest(data: string, startSeq: number): ProcessedAgentStatusChunk['payloads'] {
    if (!this.record) {
      return []
    }
    const record = this.record + data
    const end = RECORD_END.exec(record)
    const isRecord = mayStartStatusRecord(record)
    const isOpen =
      startSeq === this.nextSeq && isRecord && !end && record.length <= MAX_RECORD_CHARS
    const isWhole = startSeq === this.nextSeq && isRecord && end
    this.record = isOpen ? record : ''
    this.nextSeq = startSeq + data.length
    return isWhole
      ? createAgentStatusOscProcessor()(record.slice(0, end.index + end[0].length)).payloads
      : []
  }
}
