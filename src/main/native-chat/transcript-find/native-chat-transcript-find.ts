import { existsSync } from 'node:fs'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat/native-chat-agent-support'
import type {
  NativeChatFindArgs,
  NativeChatFindInput,
  NativeChatFindOutcome,
  NativeChatFindResult
} from '../../../shared/native-chat/find/native-chat-session-find'
import { LazyWorkerThreadHost } from '../../worker-threads/lazy-worker-thread-host'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/native-chat-line-decoder'
import { openTranscriptReadStream } from '../transcript-filesystem/wsl-transcript-fs-access'
import {
  boundaryFingerprint,
  readTranscriptFileVersion,
  transcriptFileVersionChanged,
  type TranscriptFileVersion
} from '../transcript-watching/transcript-file-version'
import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'
import { withNativeChatFindAdmission } from './native-chat-find-admission'
import { resolveNativeChatFindTranscript } from './native-chat-find-transcript-source'
import type {
  NativeChatTranscriptFindCommand,
  NativeChatTranscriptFindResponse
} from './native-chat-transcript-find-protocol'

/** Find stays warm while someone types or steps; idle for this long, it lets go of everything. */
const FIND_IDLE_MS = 60_000
/** Bytes per hand-off to the worker; each waits for the last, so a read never outruns it. */
const SEND_CHUNK_BYTES = 1024 * 1024

function nativeChatFindWorkerFactory() {
  const path = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'native-chat-transcript-find-worker-entry.js'
  )
  if (!existsSync(path)) {
    throw new Error(`Chat find worker entry not found: ${path}`)
  }
  return spawnWorkerThread(path, {
    name: 'orca-native-chat-find',
    resourceLimits: { maxOldGenerationSizeMb: 256 }
  })
}

type Call = {
  onResponse: (response: NativeChatTranscriptFindResponse) => void
  onGone: (error: Error) => void
}

export class NativeChatTranscriptFind {
  private nextId = 0
  private readonly calls = new Map<number, Call>()
  private readonly host: LazyWorkerThreadHost<NativeChatTranscriptFindResponse>
  private readonly checkpoints = new Map<
    string,
    { file: TranscriptFileVersion; version: string; boundary: string }
  >()

  constructor(factory: WorkerThreadFactory = nativeChatFindWorkerFactory) {
    this.host = new LazyWorkerThreadHost({
      factory,
      idleTeardownMs: FIND_IDLE_MS,
      isIdle: () => this.calls.size === 0,
      onMessage: (response) => this.calls.get(response.id)?.onResponse(response),
      onError: (error) => this.retire(error),
      onExit: () => this.retire(new Error('Chat find worker exited')),
      onUnavailable: () => undefined
    })
  }

  /** `args.transcriptPath` is already mapped onto this host, as reads map it. */
  find(args: NativeChatFindArgs, signal?: AbortSignal): Promise<NativeChatFindOutcome> {
    return withNativeChatFindAdmission(signal, () => this.findAdmitted(args, signal))
  }

  private async findAdmitted(
    args: NativeChatFindArgs,
    signal?: AbortSignal
  ): Promise<NativeChatFindOutcome> {
    const { agent, sessionId, input } = args
    if (resolveNativeChatTranscriptAgent(agent) === 'opencode') {
      const { findInOpenCodeTranscript } = await import('./native-chat-opencode-find')
      return findInOpenCodeTranscript(args, signal)
    }
    if (!nativeChatLineDecoderForAgent(agent)) {
      return { unsupported: true }
    }
    let transcript: Awaited<ReturnType<typeof resolveNativeChatFindTranscript>>
    try {
      transcript = await resolveNativeChatFindTranscript(
        agent,
        sessionId,
        args.transcriptPath,
        signal
      )
    } catch (error) {
      signal?.throwIfAborted()
      return { error: wslTranscriptFsRefusal(error).message }
    }
    if (!transcript) {
      return { error: 'Transcript unavailable' }
    }
    const { path: filePath, version: file } = transcript
    if (file.size === 0) {
      return { totalMatches: 0, activeIndex: -1, navigation: [], match: null }
    }
    const source = `${agent}\0${filePath}`
    const version = `${source}\0${file.identity}\0${file.size}\0${file.mtimeMs}\0${file.ctimeMs}`
    const previous = this.host.current ? this.checkpoints.get(source) : undefined
    const resume =
      previous &&
      previous.file.identity === file.identity &&
      file.size > previous.file.size &&
      (await boundaryFingerprint(filePath, previous.file.size, signal)) === previous.boundary
        ? { version: previous.version, offset: previous.file.size }
        : undefined
    signal?.throwIfAborted()
    const reply = await this.scan(agent, filePath, version, file, input, resume, signal)
    this.checkpoints.delete(source)
    this.checkpoints.set(source, { file, version, boundary: reply.boundary })
    if (this.checkpoints.size > 2) {
      this.checkpoints.delete(this.checkpoints.keys().next().value!)
    }
    return reply.result
  }

  dispose(): void {
    this.retire(new Error('Chat find stopped'))
  }

  private retire(error: Error): void {
    this.checkpoints.clear()
    this.host.destroy()
    this.fail(error)
  }

  private fail(error: Error): void {
    const calls = [...this.calls.values()]
    this.calls.clear()
    for (const call of calls) {
      call.onGone(error)
    }
  }

  private scan(
    agent: AgentType,
    filePath: string,
    version: string,
    file: TranscriptFileVersion,
    input: NativeChatFindInput,
    resume: { version: string; offset: number } | undefined,
    signal?: AbortSignal
  ): Promise<{ result: NativeChatFindResult; boundary: string }> {
    const worker = this.host.ensure()
    if (!worker) {
      return Promise.reject(new Error('Chat find unavailable'))
    }
    this.host.clearIdleTimer()
    const id = ++this.nextId
    const post = (command: NativeChatTranscriptFindCommand, transfer?: ArrayBuffer[]): void =>
      worker.postMessage(command, transfer)
    let acked: (() => void) | null = null
    const controller = new AbortController()
    return new Promise<{ result: NativeChatFindResult; boundary: string }>((resolve, reject) => {
      const settle = (): void => {
        this.calls.delete(id)
        controller.abort()
        acked?.()
        signal?.removeEventListener('abort', onAbort)
        if (this.calls.size === 0) {
          this.host.scheduleIdleTeardown()
        }
      }
      const onAbort = (): void => {
        settle()
        post({ type: 'cancel', id })
        reject(signal!.reason)
      }
      const send = async (parts: Buffer[], length: number): Promise<void> => {
        // Pooled stream Buffers share memory; transfer a copy that owns exactly these bytes.
        const owned = new Uint8Array(length)
        let at = 0
        for (const part of parts) {
          owned.set(part, at)
          at += part.length
        }
        const ack = new Promise<void>((done) => {
          acked = done
        })
        post({ type: 'chunk', id, bytes: owned.buffer }, [owned.buffer])
        await ack
      }
      const feed = async (start: number): Promise<void> => {
        const stream = openTranscriptReadStream(
          filePath,
          { start, end: file.size - 1 },
          'exact',
          controller.signal
        )
        let readThrough = start
        let parts: Buffer[] = []
        let length = 0
        try {
          for await (const chunk of stream) {
            if (!this.calls.has(id)) {
              return
            }
            parts.push(chunk as Buffer)
            length += chunk.length
            readThrough += chunk.length
            if (length >= SEND_CHUNK_BYTES) {
              await send(parts, length)
              parts = []
              length = 0
            }
          }
        } finally {
          stream.destroy()
        }
        if (length > 0 && this.calls.has(id)) {
          await send(parts, length)
        }
        if (!this.calls.has(id)) {
          return
        }
        const current = await readTranscriptFileVersion(filePath, controller.signal)
        if (
          readThrough !== file.size ||
          current.identity !== file.identity ||
          current.size < file.size ||
          (current.size === file.size && transcriptFileVersionChanged(current, file))
        ) {
          throw new Error('Transcript changed while searching')
        }
        if (this.calls.has(id)) {
          post({ type: 'end', id })
        }
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.calls.set(id, {
        onResponse: (response) => {
          if (response.type === 'ack') {
            acked?.()
            return
          }
          if (response.type === 'need-bytes') {
            feed(response.offset).catch((error: unknown) => {
              if (!this.calls.has(id)) {
                return
              }
              settle()
              post({ type: 'cancel', id })
              reject(error)
            })
            return
          }
          settle()
          if (response.type === 'done') {
            resolve(response)
          } else {
            reject(new Error(response.error))
          }
        },
        onGone: (error) => {
          settle()
          reject(error)
        }
      })
      post({ type: 'search', id, version, resume, agent, filePath, input })
    })
  }
}

let shared: NativeChatTranscriptFind | null = null

export function nativeChatTranscriptFind(): NativeChatTranscriptFind {
  shared ??= new NativeChatTranscriptFind()
  return shared
}
