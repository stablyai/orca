import type { AiVaultScanIssue, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '#shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { errorMessage } from '#shared/errors/error-message'
import { locateForeignSqliteReaderEntry } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-entry-path'
import {
  recordLongJournalReadSnapshot,
  type JournalReadSnapshotOwner
} from '../../../native-chat/agent-session-journal/sql-reader/journal-read-snapshot-span'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type { WorkerRequestTransport } from '../../../worker-threads/worker-thread-transport'
import { asRecord } from '../../parsing/session-record-fields'
import { parseOpenCodeSqliteCaptureValue } from '../opencode/reader-transport/session-scanner-opencode-sqlite-worker-response'
import type {
  OrcaJournalCaptureResume,
  OrcaJournalCaptureValue,
  OrcaJournalDiscoveryRow,
  OrcaJournalSqliteRequest,
  OrcaJournalSqliteResponse
} from './orca-journal-sqlite-protocol'

const DISCOVER_TIMEOUT_MS = 30_000
const PARSE_TIMEOUT_MS = 15_000
const CAPTURE_TIMEOUT_MS = 30_000
const HOLDS_CHATS_TIMEOUT_MS = 15_000
const GRACEFUL_CLOSE_TIMEOUT_MS = 2_000
// Outlasts a 20s periodic search pass plus its walk so the worker's discovery cache stays warm.
const IDLE_TEARDOWN_MS = 60_000
const MAX_CONSECUTIVE_DEATHS = 3

type OrcaJournalSqliteWorkerData = { cancelBuffer?: SharedArrayBuffer }

const describeTimeout = (ms: number): string => `Orca journal SQLite worker timed out after ${ms}ms`

class OrcaJournalWorkerUnavailableError extends Error {}

export class OrcaJournalSqliteWorkerClient {
  private readonly log: (message: string) => void
  private readonly requests: WorkerThreadRequestQueue<
    OrcaJournalSqliteRequest,
    OrcaJournalSqliteResponse
  >

  constructor(options: {
    workerFactory: (workerData?: OrcaJournalSqliteWorkerData) => WorkerRequestTransport
    log?: (message: string) => void
    idleTeardownMs?: number
  }) {
    const log = options.log ?? ((message: string) => console.warn(message))
    this.log = log
    const cancelViews = new WeakMap<WorkerRequestTransport, Int32Array>()
    this.requests = new WorkerThreadRequestQueue({
      name: 'orca-journal-sqlite',
      factory: () => {
        const cancelBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
        const worker = options.workerFactory({ cancelBuffer })
        cancelViews.set(worker, new Int32Array(cancelBuffer))
        return worker
      },
      idleTeardownMs: options.idleTeardownMs ?? IDLE_TEARDOWN_MS,
      awaitRetirement: true,
      gracefulClose: {
        timeoutMs: GRACEFUL_CLOSE_TIMEOUT_MS,
        requestClose: (worker) => {
          const cancel = cancelViews.get(worker)
          if (cancel) {
            Atomics.store(cancel, 0, 1)
          }
          worker.postMessage({ type: 'close' })
        }
      },
      queueCap: {
        maxQueuedCalls: 64,
        describeFull: () => 'Orca journal SQLite reader queue is full.'
      },
      maxConsecutiveDeaths: MAX_CONSECUTIVE_DEATHS,
      createUnavailableError: (message) => new OrcaJournalWorkerUnavailableError(message),
      describeTimeout,
      describeExit: (code) => `Orca journal SQLite worker exited with code ${code}`,
      describeCrashLoop: (lastError) =>
        `Orca journal SQLite worker crashed repeatedly; skipping remaining sessions (${lastError})`,
      onUnavailable: (err) =>
        log(
          `Orca journal SQLite worker unavailable; skipping journal history. ${errorMessage(err)}`
        )
    })
  }

  async discover(args: {
    dbPath: string
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
    reuseQuietBeforeMs?: number
    issues: AiVaultScanIssue[]
    signal?: AbortSignal
  }): Promise<OrcaJournalDiscoveryRow[]> {
    try {
      const response = await this.dispatch(
        (id) => ({
          id,
          kind: 'orcaJournalDiscover',
          dbPath: args.dbPath,
          ...(args.folderWorkspacePathsById
            ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
            : {}),
          ...(args.taskFolderRootsByWorkspaceId
            ? { taskFolderRootsByWorkspaceId: args.taskFolderRootsByWorkspaceId }
            : {}),
          ...(args.reuseQuietBeforeMs !== undefined && Number.isFinite(args.reuseQuietBeforeMs)
            ? { reuseQuietBeforeMs: args.reuseQuietBeforeMs }
            : {})
        }),
        DISCOVER_TIMEOUT_MS,
        args.signal
      )
      if (response.kind !== 'orcaJournalDiscover') {
        throw new Error('Unexpected Orca journal discover response.')
      }
      args.issues.push(...response.value.issues)
      return response.value.rows
    } catch (err) {
      if (args.signal?.aborted) {
        throw err
      }
      args.issues.push({
        agent: 'devin',
        kind: 'scope',
        path: args.dbPath,
        ...(err instanceof OrcaJournalWorkerUnavailableError
          ? aiVaultScanIssueText('orcaJournalScannerUnavailable')
          : aiVaultScanIssueText('orcaJournalScanIncomplete', { detail: errorMessage(err) }))
      })
      return []
    }
  }

  async parse(args: {
    dbPath: string
    orcaSessionId: string
    platform: NodeJS.Platform
    fullFirstUserPrompt?: boolean
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
    signal?: AbortSignal
  }): Promise<AiVaultSession | null> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'orcaJournalParse',
        dbPath: args.dbPath,
        orcaSessionId: args.orcaSessionId,
        platform: args.platform,
        ...(args.fullFirstUserPrompt ? { fullFirstUserPrompt: true } : {}),
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {}),
        ...(args.taskFolderRootsByWorkspaceId
          ? { taskFolderRootsByWorkspaceId: args.taskFolderRootsByWorkspaceId }
          : {})
      }),
      PARSE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'orcaJournalParse') {
      throw new Error('Unexpected Orca journal parse response.')
    }
    return response.value
  }

  async capture(args: {
    dbPath: string
    orcaSessionId: string
    platform: NodeJS.Platform
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
    resume?: OrcaJournalCaptureResume
    signal?: AbortSignal
  }): Promise<OrcaJournalCaptureValue> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'orcaJournalCapture',
        dbPath: args.dbPath,
        orcaSessionId: args.orcaSessionId,
        platform: args.platform,
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {}),
        ...(args.taskFolderRootsByWorkspaceId
          ? { taskFolderRootsByWorkspaceId: args.taskFolderRootsByWorkspaceId }
          : {}),
        ...(args.resume ? { resume: args.resume } : {})
      }),
      CAPTURE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'orcaJournalCapture') {
      throw new Error('Unexpected Orca journal capture response.')
    }
    return parseOrcaJournalCaptureValue(response.value)
  }

  /** Rejects when the database can't be read or the worker can't answer; neither means empty. */
  async holdsChats(dbPath: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.dispatch(
      (id) => ({ id, kind: 'orcaJournalHoldsChats', dbPath }),
      HOLDS_CHATS_TIMEOUT_MS,
      signal
    )
    if (response.kind !== 'orcaJournalHoldsChats') {
      throw new Error('Unexpected Orca journal chats response.')
    }
    return response.value
  }

  dispose(): void {
    this.requests.dispose()
  }

  private async dispatch(
    buildRequest: (id: number) => OrcaJournalSqliteRequest,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Extract<OrcaJournalSqliteResponse, { ok: true }>> {
    let requestKind: OrcaJournalSqliteRequest['kind'] = 'orcaJournalDiscover'
    let response: OrcaJournalSqliteResponse
    try {
      response = await this.requests.dispatch(
        (id) => {
          const request = buildRequest(id)
          requestKind = request.kind
          return request
        },
        timeoutMs,
        signal
      )
    } catch (err) {
      if (err instanceof Error && err.message === describeTimeout(timeoutMs)) {
        this.log(
          `[ai-vault] Orca journal SQLite worker ${requestKind} timed out after ${timeoutMs}ms`
        )
      }
      throw err
    }
    if (response.maxSnapshotMs !== undefined) {
      const owner: JournalReadSnapshotOwner =
        requestKind === 'orcaJournalDiscover'
          ? 'ai-vault-discover'
          : requestKind === 'orcaJournalParse'
            ? 'ai-vault-parse'
            : 'ai-vault-capture'
      recordLongJournalReadSnapshot(owner, response.maxSnapshotMs, requestKind)
    }
    if (!response.ok) {
      throw new Error(response.error)
    }
    return response
  }
}

let sharedClient: Promise<OrcaJournalSqliteWorkerClient> | null = null
let reportedMissingBundle = false

export function getOrcaJournalSqliteClient(): Promise<OrcaJournalSqliteWorkerClient> {
  if (sharedClient) {
    return sharedClient
  }
  const pending = locateForeignSqliteReaderEntry(__dirname).then((workerPath) => {
    if (!workerPath && sharedClient === pending) {
      sharedClient = null
    }
    if (workerPath) {
      reportedMissingBundle = false
    }
    return new OrcaJournalSqliteWorkerClient({
      ...(workerPath ? {} : { log: reportMissingBundleOnce }),
      workerFactory: (workerData) => {
        if (!workerPath) {
          throw new Error(`Orca journal SQLite worker entry not found under ${__dirname}`)
        }
        return spawnWorkerThread(workerPath, {
          name: 'orca-foreign-sqlite-reader',
          ...(workerData ? { workerData } : {})
        })
      }
    })
  })
  sharedClient = pending
  return pending
}

function reportMissingBundleOnce(message: string): void {
  if (!reportedMissingBundle) {
    reportedMissingBundle = true
    console.warn(message)
  }
}

export async function discoverOrcaJournalRowsViaWorker(args: {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  reuseQuietBeforeMs?: number
  issues: AiVaultScanIssue[]
  signal?: AbortSignal
}): Promise<OrcaJournalDiscoveryRow[]> {
  return (await getOrcaJournalSqliteClient()).discover(args)
}

export async function parseOrcaJournalSessionViaWorker(args: {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AiVaultSession | null> {
  return (await getOrcaJournalSqliteClient()).parse(args)
}

export async function captureOrcaJournalSessionViaWorker(args: {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  resume?: OrcaJournalCaptureResume
  signal?: AbortSignal
}): Promise<OrcaJournalCaptureValue> {
  return (await getOrcaJournalSqliteClient()).capture(args)
}

function parseOrcaJournalCaptureValue(value: unknown): OrcaJournalCaptureValue {
  const { session, messages } = parseOpenCodeSqliteCaptureValue(value)
  const record = asRecord(value)
  return {
    session,
    messages,
    mode: record?.mode === 'append' ? 'append' : 'replace',
    committedSequence: typeof record?.committedSequence === 'number' ? record.committedSequence : 0,
    ...(typeof record?.prefixHash === 'string' && record.prefixHash.length > 0
      ? { prefixHash: record.prefixHash }
      : {})
  }
}
