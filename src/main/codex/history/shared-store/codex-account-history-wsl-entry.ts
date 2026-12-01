import { watch } from 'node:fs'
import { mkdir, opendir, rm, utimes } from 'node:fs/promises'
import { setImmediate as nextIoTurn, setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  createNdjsonParser,
  encodeNdjson
} from '../../../../shared/json-stream/main-process-ndjson-framer'
import { buildWslCodexAppServerCommand } from '../../../codex-cli/wsl-codex-command'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import {
  runCodexAppServerSession,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import {
  WSL_HISTORY_BUSY,
  WSL_HISTORY_FRAME_BYTES,
  type WslHistoryCommand,
  type WslHistoryResponse,
  type WslHistoryResult
} from './wsl-codex-history-protocol'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'
import { importCodexHistory } from '../import/codex-history-import'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'
import { watchWslHistoryOwner } from './wsl-codex-history-owner'

const ORCA_STATE = join(homedir(), '.local', 'share', 'orca')
const IMPORT_STATE = join(ORCA_STATE, 'codex-account-history')
const FOREGROUND_DB = join(IMPORT_STATE, 'foreground.sqlite')
const PENDING_DIR = join(ORCA_STATE, 'codex-index-pending')
const PUBLICATION_WAIT_MS = 2_000
// Concurrent account transitions share the launch helper's existing ten-minute budget.
const FOREGROUND_WAIT_MS = 9 * 60_000
const FOREGROUND_LOCK_WAIT_MS = 100
const WATCH_LIMIT_ERRORS = new Set(['ENOSPC', 'EMFILE', 'ENFILE'])

async function runPriorityPublication<T>(
  publication: CodexHistoryGuestLock,
  signal: AbortSignal,
  job: () => Promise<T>
): Promise<T | null> {
  const run = () =>
    publication.run(async () => {
      // Give queued EOF a chance to revoke publication after any lock wait.
      await nextIoTurn()
      signal.throwIfAborted()
      return job()
    })
  const immediate = await run()
  if (immediate !== null) {
    return immediate
  }
  // Notify the current healer only when it is in the way. The foreground lock remains authoritative.
  const now = new Date()
  await utimes(FOREGROUND_DB, now, now)
  const deadline = performance.now() + PUBLICATION_WAIT_MS
  for (let waitMs = 10; performance.now() < deadline; waitMs = Math.min(waitMs * 2, 150)) {
    await delay(waitMs, undefined, { signal })
    const next = await run()
    if (next !== null) {
      return next
    }
  }
  return null
}

const PUBLICATION_DB = join(IMPORT_STATE, 'publication.sqlite')
const STOPPED = { result: 'stopped' }

class PublicationBusy extends Error {}

async function pendingResult(result: string, signal: AbortSignal): Promise<WslHistoryResult> {
  const names = await listCodexIndexPendingRollouts(PENDING_DIR)
  signal.throwIfAborted()
  let bytes = 1024
  for (let i = 0; i < names.length; i += 1) {
    bytes += Buffer.byteLength(JSON.stringify(names[i])) + 1
    if (bytes >= WSL_HISTORY_FRAME_BYTES) {
      return { result, pending: names.slice(0, i), pendingIncomplete: true }
    }
  }
  return { result, pending: names }
}

async function hasMarkers(): Promise<boolean> {
  const dir = await opendir(PENDING_DIR).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!dir) {
    return false
  }
  try {
    return (await dir.read()) !== null
  } finally {
    await dir.close()
  }
}

async function clearMarkers(names: readonly unknown[], signal: AbortSignal): Promise<void> {
  for (const name of names) {
    signal.throwIfAborted()
    if (typeof name === 'string' && name.startsWith('rollout-') && basename(name) === name) {
      await rm(join(PENDING_DIR, name), { force: true })
    }
  }
}

function watchHealPreemption(signal: AbortSignal, preempt: () => void) {
  try {
    const watcher = watch(FOREGROUND_DB, { signal }, preempt)
    watcher.on('error', (error) => {
      if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
        preempt()
      }
      watcher.close()
    })
    return watcher
  } catch (error) {
    if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
      throw error
    }
    // The batch can still release publication ownership normally without a wake signal.
    return undefined
  }
}

type HealBatch = {
  rpc: CodexAppServerRpc
  signal: AbortSignal
  finish(): void
  clearing?: Promise<void>
}

async function serveHealBatch(
  id: number,
  storeHome: string,
  timeoutMs: number,
  batches: Map<number, HealBatch>,
  request: AbortSignal,
  send: (response: WslHistoryResponse) => void
): Promise<WslHistoryResult> {
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB)
  const preempted = new AbortController()
  const signal = AbortSignal.any([request, preempted.signal])
  const preempt = (): void => {
    if (!signal.aborted) {
      preempted.abort()
      send({ id, event: 'preempt' })
    }
  }
  try {
    // Observe foreground ownership before the first read, while publication is already held.
    const watcher = watchHealPreemption(signal, preempt)
    try {
      if ((await foreground.run(async () => true)) === null) {
        preempt()
      }
      signal.throwIfAborted()
      await runCodexAppServerSession(
        {
          command: '/bin/sh',
          args: [
            '-c',
            buildWslCodexAppServerCommand(storeHome, CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS)
          ],
          cliPath: null,
          timeoutMs,
          signal,
          usePortableSupervisor: true
        },
        async (rpc) => {
          const done = Promise.withResolvers<void>()
          batches.set(id, { rpc, signal, finish: done.resolve })
          send({ id, event: 'ready' })
          await done.promise
        }
      )
      return { result: 'healed' }
    } finally {
      await batches.get(id)?.clearing?.catch(() => {})
      batches.get(id)?.finish()
      batches.delete(id)
      watcher?.close()
    }
  } catch (error) {
    if (signal.aborted) {
      return STOPPED
    }
    throw error
  } finally {
    foreground.close()
  }
}

async function runPublicationPass(
  publication: CodexHistoryGuestLock,
  mode: 'share' | 'unshare',
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<WslHistoryResult | null> {
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB, FOREGROUND_LOCK_WAIT_MS)
  const expiresAt = Date.now() + FOREGROUND_WAIT_MS
  try {
    do {
      const result = await foreground.run(async () => {
        return {
          applied: await runPriorityPublication(publication, signal, () =>
            runMetadataPass(mode, home, storeHome, signal)
          )
        }
      })
      if (result !== null) {
        return result.applied
      }
      await nextIoTurn()
    } while (!signal.aborted && Date.now() < expiresAt)
    return null
  } finally {
    foreground.close()
  }
}

async function runMetadataPass(
  mode: 'share' | 'unshare',
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<WslHistoryResult> {
  signal.throwIfAborted()
  const onWarning = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error))
  }
  if (mode === 'unshare') {
    const complete = await unshareCodexAccountHistory({ accountHome: home, storeHome, onWarning })
    return pendingResult(complete ? 'unshared' : 'incomplete', signal)
  }
  const result = await shareCodexAccountHistory({
    accountHome: home,
    storeHome,
    sqliteHome: storeHome,
    indexPendingDir: PENDING_DIR,
    platform: 'linux',
    onWarning
  })
  return pendingResult(result, signal)
}

async function importSource(
  sourceHome: string,
  storeHome: string,
  publication: CodexHistoryGuestLock,
  owner: AbortSignal
): Promise<WslHistoryResult> {
  const contention = new AbortController()
  const signal = AbortSignal.any([owner, contention.signal])
  const importLock = new CodexHistoryGuestLock(join(IMPORT_STATE, 'import.sqlite'))
  try {
    const copied = await importLock.run(async () => {
      const foreground = new CodexHistoryGuestLock(FOREGROUND_DB, FOREGROUND_LOCK_WAIT_MS)
      const ledgerPath = join(IMPORT_STATE, 'import-ledger.json')
      const withPublication = <T>(job: () => Promise<T>): Promise<T | null> =>
        foreground.run(() => runPriorityPublication(publication, signal, job))
      try {
        // Give an active heal one chance to yield before opening the source.
        const available = await withPublication(async () => true)
        await nextIoTurn()
        if (available === null || signal.aborted) {
          return null
        }
        const ledgerStorage = await WslCodexHistoryImportLedger.open(IMPORT_STATE, ledgerPath)
        try {
          return await importCodexHistory({
            importHome: sourceHome,
            storeHome,
            ledgerPath,
            ledgerStorage,
            signal,
            indexPendingDir: PENDING_DIR,
            runId: `wsl${process.pid}`,
            isCurrent: () => !signal.aborted,
            waitForLaunches: async () => {},
            publish: async (job) => {
              const result = await withPublication(job)
              if (result === null) {
                contention.abort()
                return 'refused'
              }
              return result
            }
          })
        } finally {
          ledgerStorage.close()
        }
      } finally {
        foreground.close()
      }
    })
    const result = copied === null || signal.aborted ? 'stopped' : 'imported'
    if (owner.aborted) {
      return { result, pendingIncomplete: true }
    }
    return (
      (await publication.run(() => pendingResult(result, owner))) ?? {
        result,
        pendingIncomplete: true
      }
    )
  } finally {
    importLock.close()
  }
}

type Request = Extract<WslHistoryCommand, { id: number }>

async function runRequest(
  command: Request,
  signal: AbortSignal,
  batches: Map<number, HealBatch>,
  send: (response: WslHistoryResponse) => void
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
  const publication = new CodexHistoryGuestLock(PUBLICATION_DB)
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
          serveHealBatch(command.id, command.storeHome, command.timeoutMs, batches, signal, send)
        )
        break
      case 'heal-clear':
        result = await publication.run(async () => {
          await clearMarkers(command.names, signal)
          return { result: 'cleared' }
        })
        break
      default:
        throw new Error('Unknown Codex history request')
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
  const owner = watchWslHistoryOwner()
  const batches = new Map<number, HealBatch>()
  const active = new Map<number, { controller: AbortController; task: Promise<void> }>()
  const send = (response: WslHistoryResponse): void => {
    if (!owner.signal.aborted) {
      process.stdout.write(encodeNdjson(response, WSL_HISTORY_FRAME_BYTES))
    }
  }
  const receive = (value: unknown): void => {
    if (owner.signal.aborted || !value || typeof value !== 'object' || !('op' in value)) {
      return
    }
    const command = value as WslHistoryCommand
    if (command.op === 'close') {
      process.stdin.destroy()
      return
    }
    if (command.op === 'cancel') {
      active.get(command.targetId)?.controller.abort()
      return
    }
    if (!Number.isSafeInteger(command.id) || command.id <= 0 || active.has(command.id)) {
      return
    }
    const { id } = command
    const controller = new AbortController()
    const signal = AbortSignal.any([owner.signal, controller.signal])
    const task = runRequest(command, signal, batches, send)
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
      .finally(() => active.delete(id))
    active.set(id, { controller, task })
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
    owner.release()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
