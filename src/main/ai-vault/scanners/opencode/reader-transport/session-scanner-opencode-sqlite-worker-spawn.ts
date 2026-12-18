import { aiVaultScopePathsForWslDistro } from '../../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  recordSessionScanIssue,
  scanIssueTextFromError
} from '../../../parsing/session-scan-issues'
import type * as AiVault from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import { openCodeTranscriptPageLimit } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-transcript-page-limit'
import type { SessionFileCandidate } from '../../../session-scanner-types'
import type {
  OpenCodeNativeChatReadRequest,
  OpenCodeSqliteCaptureValue,
  OpenCodeSqliteReferencePageValue
} from './session-scanner-opencode-sqlite-worker-protocol'
import type { OpenCodeSqliteWorkerClient } from './session-scanner-opencode-sqlite-worker-client'
import { getNativeOpenCodeSqliteClient } from './session-scanner-opencode-sqlite-shared-client'
import {
  buildOpenCodeSqliteCandidatePath,
  splitOpenCodeSqliteCandidate
} from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  mapOpenCodeWslSession,
  openCodeWslClient,
  openCodeWslPath
} from './session-scanner-opencode-wsl-client'
import { runOpenCodeSqliteScanRequest } from '../sqlite/session-scanner-opencode-sqlite-scan-scope'
import {
  noteAiVaultScanDatabases,
  openAiVaultScanSource
} from '../../../scan-lifecycle/ai-vault-scan-progress'

// Even 255-byte legacy file names keep a request near half the process transport's 1 MiB frame cap.
const STORED_SESSION_ID_REQUEST_CHUNK = 2000

export type SqliteParseArgs = Omit<Parameters<OpenCodeSqliteWorkerClient['parse']>[0], 'agent'>
export type SqliteCaptureArgs = Omit<Parameters<OpenCodeSqliteWorkerClient['capture']>[0], 'agent'>
export type SqliteListArgs = Omit<Parameters<OpenCodeSqliteWorkerClient['list']>[0], 'agent'>

export const listOpenCodeSqliteSessionsViaWorker = (args: SqliteListArgs) => listForHost(args)
export const listOpenCode2SqliteSessionsViaWorker = (args: SqliteListArgs) =>
  listForHost({ ...args, agent: 'opencode2' })

export async function listForHost(
  args: Parameters<OpenCodeSqliteWorkerClient['list']>[0]
): Promise<SessionFileCandidate[]> {
  const agent = args.agent ?? 'opencode'
  // A Hermes list is always its store's main list; a scope only adds rows to it.
  const scoped = Boolean(args.scopePaths?.length) && agent !== 'hermes'
  const issues: AiVault.AiVaultScanIssue[] = []
  const closeSource =
    !scoped && args.dbPaths.length > 0 ? openAiVaultScanSource(args.signal, agent) : null
  try {
    const candidates = await listCandidatesForHost({ ...args, issues })
    // A database counts once it holds this agent's sessions: OpenCode 1 and 2 share one file.
    const dbPaths = candidates.map((c) => splitOpenCodeSqliteCandidate(c.file.path, agent)?.dbPath)
    if (!scoped) {
      noteAiVaultScanDatabases(args.signal, agent, new Set(dbPaths.filter(Boolean)).size)
    }
    return candidates
  } finally {
    for (const issue of issues) {
      const sameScannerUnavailable = (existing: AiVault.AiVaultScanIssue): boolean =>
        issue.messageCode === 'openCodeScannerUnavailable' &&
        existing.messageCode === 'openCodeScannerUnavailable' &&
        existing.executionHostId === issue.executionHostId
      if (
        !args.issues.some(
          (existing) =>
            sameScannerUnavailable(existing) ||
            (existing.agent === issue.agent &&
              existing.path === issue.path &&
              existing.kind === issue.kind &&
              existing.message === issue.message &&
              existing.executionHostId === issue.executionHostId)
        )
      ) {
        recordSessionScanIssue(args.issues, issue)
      }
    }
    closeSource?.()
  }
}

async function listCandidatesForHost(
  args: Parameters<OpenCodeSqliteWorkerClient['list']>[0]
): Promise<SessionFileCandidate[]> {
  throwIfSignalAborted(args.signal)
  const native: string[] = []
  const groups = new Map<string, { distro: string; paths: Map<string, string> }>()
  for (const path of args.dbPaths) {
    const wsl = openCodeWslPath(path)
    if (!wsl) {
      native.push(path)
      continue
    }
    const key = wsl.distro.toLowerCase()
    const group = groups.get(key) ?? {
      distro: wsl.distro,
      paths: new Map<string, string>()
    }
    group.paths.set(wsl.linuxPath, path)
    groups.set(key, group)
  }
  const candidates = await Promise.all([
    native.length
      ? getNativeOpenCodeSqliteClient().then((client) => client.list({ ...args, dbPaths: native }))
      : Promise.resolve([]),
    ...[...groups.values()].map(async ({ distro, paths }) => {
      const scopePaths = args.scopePaths?.length
        ? aiVaultScopePathsForWslDistro(args.scopePaths, distro)
        : args.scopePaths
      // A Hermes scope adds in-scope rows to its newest ones; elsewhere it is the whole request.
      if (args.scopePaths?.length && scopePaths?.length === 0 && args.agent !== 'hermes') {
        return []
      }
      const first = paths.values().next().value!
      const issues: AiVault.AiVaultScanIssue[] = []
      try {
        const result = await runOpenCodeSqliteScanRequest(
          args.signal,
          async (signal) => {
            const client = await openCodeWslClient(distro, first, signal)
            return client.list({
              ...args,
              signal,
              dbPaths: [...paths.keys()],
              scopePaths,
              issues
            })
          },
          args.agent
        )
        return result.flatMap((candidate) => {
          const parsed = splitOpenCodeSqliteCandidate(candidate.file.path, args.agent)
          const original = parsed && paths.get(parsed.dbPath)
          return parsed && original
            ? [
                {
                  ...candidate,
                  file: {
                    ...candidate.file,
                    path: buildOpenCodeSqliteCandidatePath(original, parsed.sessionId)
                  }
                }
              ]
            : []
        })
      } catch (error) {
        throwIfSignalAborted(args.signal)
        issues.push({
          agent: args.agent ?? 'opencode',
          kind: 'scope',
          path: first,
          ...scanIssueTextFromError(error)
        })
        return []
      } finally {
        args.issues.push(
          ...issues.map((issue) => ({
            ...issue,
            path: paths.get(issue.path) ?? issue.path
          }))
        )
      }
    })
  ])
  throwIfSignalAborted(args.signal)
  return candidates.flat().sort((a, b) => b.file.mtimeMs - a.file.mtimeMs)
}

async function runSingleSessionForHost<
  TArgs extends {
    dbPath: string
    sessionId: string
    platform: NodeJS.Platform
    agent?: Parameters<OpenCodeSqliteWorkerClient['parse']>[0]['agent']
    signal?: AbortSignal
  },
  TResult
>(
  args: TArgs,
  run: (client: OpenCodeSqliteWorkerClient, callArgs: TArgs) => Promise<TResult>,
  mapWsl: (result: TResult, path: string) => TResult
): Promise<TResult> {
  const wsl = openCodeWslPath(args.dbPath)
  if (!wsl) {
    return run(await getNativeOpenCodeSqliteClient(), args)
  }
  const result = await runOpenCodeSqliteScanRequest(
    args.signal,
    async (signal) =>
      run(await openCodeWslClient(wsl.distro, args.dbPath, signal), {
        ...args,
        signal,
        dbPath: wsl.linuxPath,
        platform: 'linux'
      }),
    args.agent
  )
  return mapWsl(result, wslResultPath(args))
}

export function parseForHost(
  args: Parameters<OpenCodeSqliteWorkerClient['parse']>[0]
): Promise<AiVault.AiVaultSession | null> {
  return runSingleSessionForHost(args, (client, next) => client.parse(next), mapOpenCodeWslSession)
}

export function captureForHost(
  args: Parameters<OpenCodeSqliteWorkerClient['capture']>[0]
): Promise<OpenCodeSqliteCaptureValue> {
  return runSingleSessionForHost(
    args,
    (client, next) => client.capture(next),
    (capture, path) => ({ ...capture, session: mapOpenCodeWslSession(capture.session, path) })
  )
}

export function readReferencePageForHost(
  args: Parameters<OpenCodeSqliteWorkerClient['readReferencePage']>[0]
): Promise<OpenCodeSqliteReferencePageValue> {
  return runSingleSessionForHost(
    args,
    (client, next) => client.readReferencePage(next),
    (result, path) => ({ ...result, session: mapOpenCodeWslSession(result.session, path) })
  )
}

function wslResultPath(args: Parameters<OpenCodeSqliteWorkerClient['parse']>[0]): string {
  return args.agent === 'devin'
    ? buildOpenCodeSqliteCandidatePath(args.dbPath, args.sessionId)
    : args.dbPath
}

/** A native chat read, on WSL through the distro's own reader. */
export async function readNativeChatForHost(
  request: Omit<OpenCodeNativeChatReadRequest, 'id'>,
  signal?: AbortSignal
) {
  const wsl = openCodeWslPath(request.dbPath)
  const client = wsl
    ? await openCodeWslClient(wsl.distro, request.dbPath, signal)
    : await getNativeOpenCodeSqliteClient()
  return client.readNativeChat({ ...request, dbPath: wsl?.linuxPath ?? request.dbPath }, signal)
}

export async function readOpenCodeTranscriptPageViaWorker(
  args: {
    dbPath: string
    sessionId: string
    limit: number
    beforeMessageRowId?: number
    agent?: 'zcode'
  },
  signal?: AbortSignal
) {
  const value = await readNativeChatForHost(
    { ...args, limit: openCodeTranscriptPageLimit(args.limit), kind: 'native-page' },
    signal
  )
  if (value !== null && !('items' in value)) {
    throw new Error('Invalid OpenCode transcript page')
  }
  return value
}

export async function readOpenCodeTranscriptSignalViaWorker(
  args: {
    dbPath: string
    sessionId: string
    agent?: 'zcode'
  },
  signal?: AbortSignal
) {
  const value = await readNativeChatForHost({ ...args, kind: 'native-signal' }, signal)
  if (value !== null && !('messageCount' in value)) {
    throw new Error('Invalid OpenCode transcript signal')
  }
  return value
}

async function openCodeClientForDb(dbPath: string, signal?: AbortSignal) {
  const wsl = openCodeWslPath(dbPath)
  const client = wsl
    ? await openCodeWslClient(wsl.distro, dbPath, signal)
    : await getNativeOpenCodeSqliteClient()
  return { client, readerDbPath: wsl?.linuxPath ?? dbPath }
}

export async function readOpenCodeForkCoverageViaWorker(
  args: { dbPath: string; sessionId: string; sourceSessionId: string },
  signal?: AbortSignal
): Promise<string[]> {
  const { client, readerDbPath } = await openCodeClientForDb(args.dbPath, signal)
  return client.readForkCoverage({ ...args, dbPath: readerDbPath }, signal)
}

export async function readStoredOpenCodeSessionIdsViaWorker(
  args: { dbPath: string; sessionIds: readonly string[] },
  signal?: AbortSignal
): Promise<string[]> {
  const { client, readerDbPath } = await openCodeClientForDb(args.dbPath, signal)
  const stored: string[] = []
  for (let start = 0; start < args.sessionIds.length; start += STORED_SESSION_ID_REQUEST_CHUNK) {
    const sessionIds = args.sessionIds.slice(start, start + STORED_SESSION_ID_REQUEST_CHUNK)
    stored.push(
      ...(await client.readStoredSessionIds({ dbPath: readerDbPath, sessionIds }, signal))
    )
  }
  return stored
}
