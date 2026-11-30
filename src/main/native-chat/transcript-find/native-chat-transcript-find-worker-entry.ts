import { parentPort } from 'node:worker_threads'
import {
  selectNativeChatFindMatch,
  type NativeChatFindInput,
  type NativeChatFindDocument
} from '../../../shared/native-chat/find/native-chat-session-find'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { parseCodexFindAnchor } from '../../../shared/native-chat/find/codex-find-anchor'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/native-chat-line-decoder'
import { extendTranscriptBoundary } from '../transcript-watching/transcript-file-version'
import {
  countNativeChatFindSources,
  NativeChatTranscriptFindScan,
  type NativeChatFindSource
} from './native-chat-transcript-find-scan'
import type {
  NativeChatTranscriptFindCommand,
  NativeChatTranscriptFindResponse
} from './native-chat-transcript-find-protocol'

installWorkerSendLedger('orca-native-chat-find')

type Scan = {
  id: number
  version: string
  input: NativeChatFindInput
  scan: NativeChatTranscriptFindScan
  boundary: Buffer
  grok: boolean
}
let pending: Scan | null = null
let kept: (Scan & { sources: NativeChatFindSource[] | null }) | null = null
let completed: { version: string; query: string; documents: NativeChatFindDocument[] } | null = null

function send(response: NativeChatTranscriptFindResponse): void {
  parentPort?.postMessage(response)
}

function finish(
  id: number,
  version: string,
  input: NativeChatFindInput,
  documents: NativeChatFindDocument[],
  boundary: Buffer,
  grok: boolean
): void {
  completed = { version, query: input.query, documents }
  let messageAnchor = input.messageAnchor
  if (typeof messageAnchor === 'string') {
    messageAnchor = parseCodexFindAnchor(messageAnchor)?.itemId ?? messageAnchor
    if (grok) {
      const ending = `:${messageAnchor}`
      const matches = documents.filter((document) => document.entryId.endsWith(ending))
      if (matches.length === 1) {
        messageAnchor = matches[0]!.entryId
      }
    }
  }
  send({
    type: 'done',
    id,
    result: selectNativeChatFindMatch(documents, { ...input, messageAnchor }),
    boundary: boundary.toString('base64')
  })
}

function handle(command: NativeChatTranscriptFindCommand): void {
  if (command.type === 'search') {
    const { id, input, version } = command
    if (
      kept?.version === version &&
      completed?.version === version &&
      completed.query === input.query
    ) {
      finish(id, version, input, completed.documents, kept.boundary, kept.grok)
      return
    }
    if (kept?.version === version && kept.sources) {
      finish(
        id,
        version,
        input,
        countNativeChatFindSources(kept.sources, input.query),
        kept.boundary,
        kept.grok
      )
      return
    }
    const decode = nativeChatLineDecoderForAgent(command.agent)
    if (!decode) {
      send({ type: 'failed', id: command.id, error: 'Transcript unavailable' })
      return
    }
    const append =
      kept && kept.version === command.resume?.version && kept.input.query === input.query
        ? kept
        : null
    pending = {
      id,
      version,
      input,
      scan: append?.scan ?? new NativeChatTranscriptFindScan(command.filePath, decode, input.query),
      boundary: append?.boundary ?? Buffer.alloc(0),
      grok: command.agent === 'grok'
    }
    kept = null
    completed = null
    send({ type: 'need-bytes', id, offset: append && command.resume ? command.resume.offset : 0 })
    return
  }
  if (pending?.id !== command.id) {
    return
  }
  if (command.type === 'cancel') {
    pending = null
    return
  }
  if (command.type === 'chunk') {
    const chunk = Buffer.from(command.bytes)
    pending.scan.push(chunk)
    pending.boundary = extendTranscriptBoundary(pending.boundary, chunk)
    send({ type: 'ack', id: command.id })
    return
  }
  const scan = pending
  pending = null
  const { documents, sources } = scan.scan.snapshot()
  kept = { ...scan, sources }
  finish(command.id, scan.version, scan.input, documents, scan.boundary, scan.grok)
}

parentPort?.on('message', (command: NativeChatTranscriptFindCommand) => {
  try {
    handle(command)
  } catch (error) {
    if (pending?.id === command.id) {
      pending = null
    }
    send({
      type: 'failed',
      id: command.id,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})
