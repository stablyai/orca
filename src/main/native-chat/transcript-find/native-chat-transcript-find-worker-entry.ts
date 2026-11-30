import { parentPort } from 'node:worker_threads'
import {
  selectNativeChatFindMatch,
  type NativeChatFindInput,
  type NativeChatFindDocument
} from '../../../shared/native-chat/find/native-chat-session-find'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/native-chat-line-decoder'
import { extendTranscriptBoundary } from '../transcript-watching/transcript-file-version'
import { NativeChatFindIndex } from './native-chat-find-index'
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
  source: string
  version: string
  input: NativeChatFindInput
  scan: NativeChatTranscriptFindScan
  boundary: Buffer
}
let pending: Scan | null = null
type Completed = {
  query: string
  documents: NativeChatFindDocument[]
  index?: NativeChatFindIndex
}
type Kept = Scan & { sources: NativeChatFindSource[] | null; completed: Completed }
const kept = new Map<string, Kept>()

function send(response: NativeChatTranscriptFindResponse): void {
  parentPort?.postMessage(response)
}

function finish(
  id: number,
  input: NativeChatFindInput,
  completed: Completed,
  boundary: Buffer
): void {
  const { documents, index } = completed
  send({
    type: 'done',
    id,
    result: index ? index.select(input) : selectNativeChatFindMatch(documents, input),
    boundary: boundary.toString('base64')
  })
}

function handle(command: NativeChatTranscriptFindCommand): void {
  if (command.type === 'search') {
    const { id, input, version } = command
    const source = findSourceKey(command.agent, command.filePath)
    const previous = kept.get(source)
    if (previous?.version === version && previous.completed.query === input.query) {
      finish(id, input, previous.completed, previous.boundary)
      return
    }
    if (previous?.version === version && previous.sources) {
      const documents = countNativeChatFindSources(previous.sources, input.query)
      previous.completed = {
        query: input.query,
        documents,
        index: new NativeChatFindIndex(
          documents.map((row, sequence) => ({ ...row, sequence, sequenceIndex: 0 }))
        )
      }
      finish(id, input, previous.completed, previous.boundary)
      return
    }
    const decode = nativeChatLineDecoderForAgent(command.agent)
    if (!decode) {
      send({ type: 'failed', id: command.id, error: 'Transcript unavailable' })
      return
    }
    const append =
      previous &&
      previous.version === command.resume?.version &&
      previous.input.query === input.query
        ? previous
        : null
    pending = {
      id,
      version,
      input,
      scan: append?.scan ?? new NativeChatTranscriptFindScan(command.filePath, decode, input.query),
      boundary: append?.boundary ?? Buffer.alloc(0),
      source
    }
    append?.scan.beginAppend()
    send({ type: 'need-bytes', id, offset: append && command.resume ? command.resume.offset : 0 })
    return
  }
  if (pending?.id !== command.id) {
    return
  }
  if (command.type === 'cancel') {
    pending.scan.cancelAppend()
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
  scan.scan.commitAppend()
  const { documents, sources, index } = scan.scan.snapshot()
  pending = null
  const completed = { query: scan.input.query, documents, index }
  kept.delete(scan.source)
  kept.set(scan.source, { ...scan, sources, completed })
  while (
    kept.size > 2 ||
    (kept.size > 1 && [...kept.values()].some((value) => value.sources === null))
  ) {
    kept.delete(kept.keys().next().value!)
  }
  finish(command.id, scan.input, completed, scan.boundary)
}

function findSourceKey(agent: string, filePath: string): string {
  return `${agent}\0${filePath}`
}

parentPort?.on('message', (command: NativeChatTranscriptFindCommand) => {
  try {
    handle(command)
  } catch (error) {
    if (pending?.id === command.id) {
      pending.scan.cancelAppend()
      pending = null
    }
    send({
      type: 'failed',
      id: command.id,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})
