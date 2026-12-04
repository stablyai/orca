import { mkdir } from 'node:fs/promises'
import {
  createNdjsonParser,
  encodeNdjson
} from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  isWslHistoryCommand,
  WSL_HISTORY_BUSY,
  WSL_HISTORY_FRAME_BYTES,
  type WslHistoryCommand,
  type WslHistoryResponse,
  type WslHistoryResult
} from './wsl-codex-history-protocol'
import {
  clearMarkers,
  hasMarkers,
  importSource,
  IMPORT_STATE,
  pendingResult,
  PUBLICATION_DB,
  runPublicationPass
} from './wsl-codex-history-publication'
import { serveHealBatch, type GuestHealBatch } from './wsl-codex-history-guest-heal'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import { watchWslHistoryOwner } from './wsl-codex-history-owner'
import {
  WSL_HISTORY_INDEXER_MODE,
  WslCodexHistoryIndexerFence
} from './wsl-codex-history-indexer-fence'

const STOPPED = { result: 'stopped' }
const indexerFence = new WslCodexHistoryIndexerFence(IMPORT_STATE)
class PublicationBusy extends Error {}

type Request = Extract<WslHistoryCommand, { id: number }>

async function runRequest(
  command: Request,
  signal: AbortSignal,
  batches: Map<number, GuestHealBatch>,
  send: (response: WslHistoryResponse) => void,
  indexerRetired: () => void
): Promise<WslHistoryResult> {
  if ('storeHome' in command && !command.storeHome.startsWith('/')) {
    throw new Error('Codex account history needs absolute Linux homes')
  }
  signal.throwIfAborted()
  if (command.op === 'heal-read') {
    const batch = batches.get(command.batchId)
    if (!batch || batch.signal.aborted) {
      return STOPPED
    }
    // Index the thread without relaying its potentially large transcript back to Windows.
    await batch.rpc.request('thread/read', { threadId: command.threadId })
    return { result: 'read' }
  }
  if (command.op === 'heal-clear' && command.batchId !== undefined) {
    const batch = batches.get(command.batchId)
    if (!batch || batch.signal.aborted || batch.clearing) {
      return STOPPED
    }
    batch.clearing = clearMarkers(command.names, AbortSignal.any([batch.signal, signal]))
    try {
      await batch.clearing
    } finally {
      batch.finish()
    }
    return { result: 'cleared' }
  }
  if (command.op === 'has-markers' && !(await hasMarkers())) {
    return { result: 'pending', pending: [] }
  }
  const publication = new CodexHistoryGuestLock(PUBLICATION_DB, 0, () => indexerFence.canPublish())
  try {
    let result: WslHistoryResult | null
    switch (command.op) {
      case 'pass':
        if (
          (command.mode !== 'share' && command.mode !== 'unshare') ||
          !command.accountHome.startsWith('/')
        ) {
          throw new Error('Invalid Codex history pass')
        }
        result = await runPublicationPass(
          publication,
          command.mode,
          command.accountHome,
          command.storeHome,
          signal
        )
        break
      case 'import':
        if (!command.sourceHome.startsWith('/')) {
          throw new Error('Codex account history needs an absolute source home')
        }
        return await importSource(command.sourceHome, command.storeHome, publication, signal)
      case 'has-markers':
        return (
          (await publication.run(() => pendingResult('pending', signal))) ?? {
            result: 'pending',
            pendingIncomplete: true
          }
        )
      case 'heal-open':
        result = await publication.run(() =>
          serveHealBatch(
            command.id,
            command.storeHome,
            command.timeoutMs,
            batches,
            signal,
            send,
            indexerRetired,
            indexerFence
          )
        )
        break
      case 'heal-clear':
        result = await publication.run(async () => {
          await clearMarkers(command.names, signal)
          return { result: 'cleared' }
        })
        break
    }
    if (result === null) {
      throw new PublicationBusy('Codex history publication is busy')
    }
    return result
  } finally {
    publication.close()
  }
}

// Pinned Node keeps guest work and its kernel locks inside the live WSL session.
async function main(): Promise<void> {
  const batches = new Map<number, GuestHealBatch>()
  const active = new Map<
    number,
    { controller: AbortController; task: Promise<void>; indexerRetired?: Promise<void> }
  >()
  const owner = watchWslHistoryOwner(async () => {
    // Marker removal can still hold publication after the writer has retired.
    const indexerRetirements = Array.from(active.values(), ({ indexerRetired }) => indexerRetired)
    await Promise.allSettled(indexerRetirements.filter((retirement) => retirement !== undefined))
  })
  const send = (response: WslHistoryResponse): void => {
    if (!owner.signal.aborted) {
      process.stdout.write(encodeNdjson(response, WSL_HISTORY_FRAME_BYTES))
    }
  }
  const receive = (value: unknown): void => {
    if (owner.signal.aborted || !isWslHistoryCommand(value)) {
      return
    }
    const command = value
    if (command.op === 'close') {
      process.stdin.destroy()
      return
    }
    if (command.op === 'cancel') {
      active.get(command.targetId)?.controller.abort()
      return
    }
    if (active.has(command.id)) {
      return
    }
    const { id } = command
    const controller = new AbortController()
    const signal = AbortSignal.any([owner.signal, controller.signal])
    const indexer = command.op === 'heal-open' ? Promise.withResolvers<void>() : undefined
    const indexerRetired = (): void => indexer?.resolve()
    const task = runRequest(command, signal, batches, send, indexerRetired)
      .then((result) => send({ id, ...result }))
      .catch((error: unknown) => {
        if (signal.aborted) {
          send({ id, ...STOPPED })
        } else {
          send({
            id,
            error: (error instanceof Error ? error.message : String(error)).slice(0, 4096),
            errorName: error instanceof Error ? error.name : undefined,
            code: error instanceof PublicationBusy ? WSL_HISTORY_BUSY : null
          })
        }
      })
      .finally(() => {
        indexerRetired()
        active.delete(id)
      })
    active.set(id, { controller, task, indexerRetired: indexer?.promise })
  }
  const parser = createNdjsonParser(receive, () => process.stdin.destroy(), {
    maxLineBytes: WSL_HISTORY_FRAME_BYTES
  })
  process.stdout.on('error', () => process.stdin.destroy())
  try {
    await mkdir(IMPORT_STATE, { recursive: true })
    owner.signal.throwIfAborted()
    process.stdin.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
    send({ id: 0, event: 'ready' })
    await new Promise<void>((resolve) =>
      owner.signal.addEventListener('abort', () => resolve(), { once: true })
    )
    await Promise.allSettled([...active.values()].map(({ task }) => task))
  } finally {
    indexerFence.close()
    owner.release()
  }
}

const run =
  process.argv[2] === WSL_HISTORY_INDEXER_MODE ? indexerFence.exec(process.argv.slice(3)) : main()
void run.catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
