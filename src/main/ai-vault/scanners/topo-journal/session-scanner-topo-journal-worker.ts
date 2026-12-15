import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { errorMessage } from '../../../../shared/errors/error-message'
import { locateForeignSqliteReaderEntry } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-entry-path'
import {
  recordLongJournalReadSnapshot,
  type JournalReadSnapshotOwner
} from '../../../native-chat/agent-session-journal/journal-read-snapshot-span'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import { asRecord } from '../../parsing/session-record-fields'
import { parseOpenCodeSqliteCaptureValue } from '../opencode/reader-transport/session-scanner-opencode-sqlite-worker-response'
import type {
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-worker.ts
  TopoJournalCaptureValue,
  TopoJournalDiscoveryRow,
  TopoJournalSqliteRequest,
  TopoJournalSqliteResponse
} from './topo-journal-sqlite-protocol'
=======
  OrcaJournalCaptureResume,
  OrcaJournalCaptureValue,
  OrcaJournalDiscoveryRow,
  OrcaJournalSqliteRequest,
  OrcaJournalSqliteResponse
} from './orca-journal-sqlite-protocol'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-worker.ts

const DISCOVER_TIMEOUT_MS = 30_000
const PARSE_TIMEOUT_MS = 15_000
const CAPTURE_TIMEOUT_MS = 30_000
const IDLE_TEARDOWN_MS = 30_000
const MAX_CONSECUTIVE_DEATHS = 3

class TopoJournalWorkerUnavailableError extends Error {}

export class TopoJournalSqliteWorkerClient {
  private readonly requests: WorkerThreadRequestQueue<
    TopoJournalSqliteRequest,
    TopoJournalSqliteResponse
  >

  constructor(options: {
    workerFactory: WorkerThreadFactory
    log?: (message: string) => void
    idleTeardownMs?: number
  }) {
    const log = options.log ?? ((message: string) => console.warn(message))
    this.requests = new WorkerThreadRequestQueue({
      factory: options.workerFactory,
      idleTeardownMs: options.idleTeardownMs ?? IDLE_TEARDOWN_MS,
      queueCap: {
        maxQueuedCalls: 64,
        describeFull: () => 'Topo journal SQLite reader queue is full.'
      },
      maxConsecutiveDeaths: MAX_CONSECUTIVE_DEATHS,
      createUnavailableError: (message) => new TopoJournalWorkerUnavailableError(message),
      describeTimeout: (ms) => `Topo journal SQLite worker timed out after ${ms}ms`,
      describeExit: (code) => `Topo journal SQLite worker exited with code ${code}`,
      describeCrashLoop: (lastError) =>
        `Topo journal SQLite worker crashed repeatedly; skipping remaining sessions (${lastError})`,
      onUnavailable: (err) =>
        log(
          `Topo journal SQLite worker unavailable; skipping journal history. ${errorMessage(err)}`
        )
    })
  }

  async discover(args: {
    dbPath: string
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    issues: AiVaultScanIssue[]
    signal?: AbortSignal
  }): Promise<TopoJournalDiscoveryRow[]> {
    try {
      const response = await this.dispatch(
        (id) => ({
          id,
          kind: 'topoJournalDiscover',
          dbPath: args.dbPath,
          ...(args.folderWorkspacePathsById
            ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
            : {})
        }),
        DISCOVER_TIMEOUT_MS,
        args.signal
      )
      if (response.kind !== 'topoJournalDiscover') {
        throw new Error('Unexpected Topo journal discover response.')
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
        ...(err instanceof TopoJournalWorkerUnavailableError
          ? aiVaultScanIssueText('topoJournalScannerUnavailable')
          : aiVaultScanIssueText('topoJournalScanIncomplete', { detail: errorMessage(err) }))
      })
      return []
    }
  }

  async parse(args: {
    dbPath: string
    topoSessionId: string
    platform: NodeJS.Platform
    fullFirstUserPrompt?: boolean
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    signal?: AbortSignal
  }): Promise<AiVaultSession | null> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'topoJournalParse',
        dbPath: args.dbPath,
        topoSessionId: args.topoSessionId,
        platform: args.platform,
        ...(args.fullFirstUserPrompt ? { fullFirstUserPrompt: true } : {}),
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {})
      }),
      PARSE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'topoJournalParse') {
      throw new Error('Unexpected Topo journal parse response.')
    }
    return response.value
  }

  async capture(args: {
    dbPath: string
    topoSessionId: string
    platform: NodeJS.Platform
    folderWorkspacePathsById?: Readonly<Record<string, string>>
    resume?: OrcaJournalCaptureResume
    signal?: AbortSignal
  }): Promise<TopoJournalCaptureValue> {
    const response = await this.dispatch(
      (id) => ({
        id,
        kind: 'topoJournalCapture',
        dbPath: args.dbPath,
        topoSessionId: args.topoSessionId,
        platform: args.platform,
        ...(args.folderWorkspacePathsById
          ? { folderWorkspacePathsById: args.folderWorkspacePathsById }
          : {}),
        ...(args.resume ? { resume: args.resume } : {})
      }),
      CAPTURE_TIMEOUT_MS,
      args.signal
    )
    if (response.kind !== 'topoJournalCapture') {
      throw new Error('Unexpected Topo journal capture response.')
    }
    return parseOrcaJournalCaptureValue(response.value)
  }

  dispose(): void {
    this.requests.dispose()
  }

  private async dispatch(
    buildRequest: (id: number) => TopoJournalSqliteRequest,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Extract<TopoJournalSqliteResponse, { ok: true }>> {
    let requestKind: TopoJournalSqliteRequest['kind'] = 'topoJournalDiscover'
    const response = await this.requests.dispatch(
      (id) => {
        const request = buildRequest(id)
        requestKind = request.kind
        return request
      },
      timeoutMs,
      signal
    )
    if (response.maxSnapshotMs !== undefined) {
      const owner: JournalReadSnapshotOwner =
        requestKind === 'topoJournalDiscover'
          ? 'ai-vault-discover'
          : requestKind === 'topoJournalParse'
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

let sharedClient: Promise<TopoJournalSqliteWorkerClient> | null = null
let reportedMissingBundle = false

export function getTopoJournalSqliteClient(): Promise<TopoJournalSqliteWorkerClient> {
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
    return new TopoJournalSqliteWorkerClient({
      ...(workerPath ? {} : { log: reportMissingBundleOnce }),
      workerFactory: () => {
        if (!workerPath) {
          throw new Error(`Topo journal SQLite worker entry not found under ${__dirname}`)
        }
        return spawnWorkerThread(workerPath, { name: 'topo-foreign-sqlite-reader' })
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

export async function discoverTopoJournalRowsViaWorker(args: {
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  issues: AiVaultScanIssue[]
  signal?: AbortSignal
}): Promise<TopoJournalDiscoveryRow[]> {
  return (await getTopoJournalSqliteClient()).discover(args)
}

export async function parseTopoJournalSessionViaWorker(args: {
  dbPath: string
  topoSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AiVaultSession | null> {
  return (await getTopoJournalSqliteClient()).parse(args)
}

export async function captureTopoJournalSessionViaWorker(args: {
  dbPath: string
  topoSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  resume?: OrcaJournalCaptureResume
  signal?: AbortSignal
}): Promise<TopoJournalCaptureValue> {
  return (await getTopoJournalSqliteClient()).capture(args)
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
