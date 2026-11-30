import type { NativeChatFindDocument } from '../../../shared/native-chat/find/native-chat-session-find'
import {
  countNativeChatFindSegments,
  foldNativeChatFindQuery,
  nativeChatFindSegments,
  nativeChatFindSourceMayMatch,
  nativeChatFindSourceText
} from '../../../shared/native-chat/find/native-chat-find-text'
import type { NativeChatLineDecoder } from '../transcript-decoding/native-chat-line-decoder'
import { transcriptFallbackId } from '../transcript-streaming/transcript-fallback-id'
import { MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES } from '../transcript-decoding/transcript-record-limit'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { NativeChatFindDocumentBudget } from './native-chat-find-document-budget'
import { NativeChatFindIndex, type OrderedFindDocument } from './native-chat-find-index'

/** A message find can match: its id and the words it draws, in chat order. */
export type NativeChatFindSource = { entryId: string; text: string }
const KEPT_SOURCES_MAX = 65_536
const KEPT_TEXT_MAX = 8 * 1024 * 1024

type AppendCheckpoint = {
  carry: Buffer[]
  carryBytes: number
  lineStart: number
  length: number
  sources: NativeChatFindSource[] | null
  textLength: number
  revised: Map<number, { document: OrderedFindDocument; source: NativeChatFindSource | undefined }>
  updates: Map<string, OrderedFindDocument>
}

/** Decodes a transcript fed front to back, as the chat's reader decodes it, keeping only the
 *  user and assistant words find searches. */
export class NativeChatTranscriptFindScan {
  private carry: Buffer[] = []
  private carryBytes = 0
  private lineStart = 0
  private readonly byId = new Map<string, number>()
  private documents: OrderedFindDocument[] = []
  private foldedQuery: string
  private readonly budget = new NativeChatFindDocumentBudget()
  private sources: NativeChatFindSource[] | null = []
  private textLength = 0
  private rankIndex: NativeChatFindIndex | undefined
  private appendCheckpoint: AppendCheckpoint | undefined

  constructor(
    private readonly filePath: string,
    private readonly decode: NativeChatLineDecoder,
    query: string
  ) {
    this.foldedQuery = foldNativeChatFindQuery(query)
  }

  push(bytes: Buffer): void {
    let from = 0
    for (let at = bytes.indexOf(0x0a); at !== -1; at = bytes.indexOf(0x0a, from)) {
      this.retain(bytes.subarray(from, at))
      this.decodeLine()
      this.lineStart += this.carryBytes + 1
      this.reset()
      from = at + 1
    }
    this.retain(bytes.subarray(from))
  }

  retarget(query: string): boolean {
    if (!this.sources || this.carryBytes !== 0) {
      return false
    }
    const folded = foldNativeChatFindQuery(query)
    const documents = this.sources.map((source, sequence) => ({
      ...countSource(source, folded),
      sequence,
      sequenceIndex: 0
    }))
    this.rankIndex = new NativeChatFindIndex(documents, 64 * 1024 * 1024)
    this.documents = documents
    this.foldedQuery = folded
    return true
  }

  beginAppend(): void {
    this.appendCheckpoint = {
      carry: this.carry,
      carryBytes: this.carryBytes,
      lineStart: this.lineStart,
      length: this.documents.length,
      sources: this.sources,
      textLength: this.textLength,
      revised: new Map(),
      updates: new Map()
    }
    this.carry = this.carry.slice()
  }

  commitAppend(): void {
    const checkpoint = this.appendCheckpoint
    if (checkpoint && this.rankIndex) {
      this.rankIndex.apply(new Set(checkpoint.updates.keys()), checkpoint.updates)
    }
    this.appendCheckpoint = undefined
  }

  cancelAppend(): void {
    const checkpoint = this.appendCheckpoint
    if (!checkpoint) {
      return
    }
    for (let index = checkpoint.length; index < this.documents.length; index++) {
      const { entryId } = this.documents[index]!
      this.byId.delete(entryId)
      this.budget.release(entryId)
    }
    this.documents.length = checkpoint.length
    this.sources = checkpoint.sources
    if (this.sources) {
      this.sources.length = checkpoint.length
    }
    for (const [index, { document, source }] of checkpoint.revised) {
      this.documents[index] = document
      if (this.sources && source) {
        this.sources[index] = source
      }
    }
    this.textLength = checkpoint.textLength
    this.carry = checkpoint.carry
    this.carryBytes = checkpoint.carryBytes
    this.lineStart = checkpoint.lineStart
    this.appendCheckpoint = undefined
  }

  end(): { documents: NativeChatFindDocument[]; sources: NativeChatFindSource[] | null } {
    this.decodeLine()
    this.reset()
    return { documents: this.documents, sources: this.sources }
  }

  /** A valid final record can draw before the newline that seals it arrives. */
  snapshot(): {
    documents: NativeChatFindDocument[]
    sources: NativeChatFindSource[] | null
    index?: NativeChatFindIndex
  } {
    if (this.carryBytes === 0) {
      this.rankIndex ??= new NativeChatFindIndex(this.documents, 64 * 1024 * 1024)
      return { documents: this.documents, sources: this.sources, index: this.rankIndex }
    }
    const source = this.lineSource()
    if (!source) {
      return { documents: this.documents, sources: null }
    }
    const documents = this.documents.slice()
    const sequence = this.byId.get(source.entryId) ?? documents.length
    documents[sequence] = { ...countSource(source, this.foldedQuery), sequence, sequenceIndex: 0 }
    return { documents, sources: null }
  }

  private retain(part: Buffer): void {
    this.carryBytes += part.length
    if (this.carryBytes <= MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES && part.length > 0) {
      this.carry.push(part)
    } else if (this.carryBytes > MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES && this.carry.length > 0) {
      this.carry = []
    }
  }

  private reset(): void {
    this.carry = []
    this.carryBytes = 0
  }

  private lineSource(): NativeChatFindSource | null {
    // The reader skips oversized records, so the chat never shows them.
    if (this.carryBytes === 0 || this.carryBytes > MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES) {
      return null
    }
    let line = (
      this.carry.length === 1 ? this.carry[0]! : Buffer.concat(this.carry, this.carryBytes)
    ).toString('utf8')
    if (line.endsWith('\r')) {
      line = line.slice(0, -1)
    }
    let message
    try {
      message = this.decode(line, transcriptFallbackId(this.filePath, this.lineStart))
    } catch {
      return null
    }
    const text = message ? nativeChatFindSourceText(message) : null
    if (!message || text === null) {
      return null
    }
    return { entryId: message.id, text }
  }

  private decodeLine(): void {
    const source = this.lineSource()
    if (!source) {
      return
    }
    // A record that rewrites an id replaces that row in place, as the reader's assembly does.
    const existing = this.byId.get(source.entryId)
    const index = existing ?? this.documents.length
    if (existing === undefined) {
      this.budget.retain(source.entryId)
    }
    const checkpoint = this.appendCheckpoint
    if (checkpoint && index < checkpoint.length && !checkpoint.revised.has(index)) {
      checkpoint.revised.set(index, {
        document: this.documents[index]!,
        source: this.sources?.[index]
      })
    }
    source.entryId = ownRetainedString(source.entryId)
    this.byId.set(source.entryId, index)
    const document = { ...countSource(source, this.foldedQuery), sequence: index, sequenceIndex: 0 }
    this.documents[index] = document
    if (checkpoint) {
      checkpoint.updates.set(source.entryId, document)
    } else {
      this.rankIndex?.apply(new Set([source.entryId]), new Map([[source.entryId, document]]))
    }
    if (this.sources) {
      this.textLength += source.text.length - (this.sources[index]?.text.length ?? 0)
      if (index >= KEPT_SOURCES_MAX || this.textLength > KEPT_TEXT_MAX) {
        this.sources = null
      } else {
        source.text = ownRetainedString(source.text)
        this.sources[index] = source
      }
    }
  }
}

function countSource(
  { entryId, text }: NativeChatFindSource,
  folded: string
): NativeChatFindDocument {
  return {
    entryId,
    count: nativeChatFindSourceMayMatch(text, folded)
      ? countNativeChatFindSegments(nativeChatFindSegments(text), folded)
      : 0
  }
}
