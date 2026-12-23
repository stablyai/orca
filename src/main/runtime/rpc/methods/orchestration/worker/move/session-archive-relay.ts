import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { RemoteRunLinkRow } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import {
  abortTurnImport,
  beginTurnImport,
  commitTurnImport,
  describeLatestTurn,
  readTurnChunk,
  writeTurnChunk,
  type ArchiveTurnRef
} from '../../../../../orchestration/workers/session-archive/session-archive-transfer'
import {
  SessionArchiveManifest,
  type SessionArchiveFile
} from '../../../../../orchestration/workers/session-archive/session-archive-manifest'

const CALL_TIMEOUT_MS = 60_000
const CHUNK_TRIES = 3
const RETRY_DELAY_MS = 2_000
/** The owner this Orca's own imports are bound to; a paired server binds them to the caller's Run. */
const LOCAL_OWNER = 'local'

/** One archive endpoint: this Orca, or a paired server reached through the Run's link to it. */
export type ArchiveHost = { kind: 'here' } | { kind: 'server'; link: RemoteRunLinkRow }
export const ARCHIVE_HERE: ArchiveHost = { kind: 'here' }

/** The parameters of one archive step: the Dispatch's archive, and what the step reads or writes. */
type ArchiveStepParams = ArchiveTurnRef & {
  turn?: number
  path?: string
  offset?: number
  importId?: string
  manifest?: SessionArchiveManifest
  contentBase64?: string
}

type Described = { rootId: string; manifest: SessionArchiveManifest | null }
type Step = 'Describe' | 'Read' | 'ImportBegin' | 'ImportChunk' | 'ImportCommit' | 'ImportAbort'

/**
 * Makes the newest whole archived turn of a Dispatch readable on `to`: nothing when both hosts
 * share one archive root, else a chunked copy through this Orca (the only side that dials both).
 * Each server checks the caller is the Run's coordinator; every file is checked on arrival and
 * the turn is published whole, or the import is dropped.
 */
export async function relayLatestTurn(
  runtime: OrcaRuntimeService,
  ref: ArchiveTurnRef,
  from: ArchiveHost,
  to: ArchiveHost
): Promise<RelayedTurn & { copied: boolean; heldTurn: number | null }> {
  const source = await describe(runtime, from, ref)
  const manifest = source.manifest
  if (!manifest) {
    throw new OrchestrationError(
      'session_archive_missing',
      `No whole archived turn of Dispatch ${ref.dispatchId} is on its source. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const target = await describe(runtime, to, ref)
  if (target.rootId === source.rootId || target.manifest?.turn === manifest.turn) {
    return { ...relayedOf(manifest), copied: false, heldTurn: target.manifest?.turn ?? null }
  }
  // The turn was packed on the target's own root (one the worker wrote to, shared with it): the
  // target holds it already and takes no imports there. Its answer may hide the manifest, since it
  // never ran that Dispatch; the copy's own root id tells.
  if (manifest.rootId === target.rootId || target.manifest?.rootId === target.rootId) {
    const held = target.manifest ?? manifest
    return { ...relayedOf(held), copied: false, heldTurn: held.turn }
  }
  const begin = { ...ref, manifest }
  const { importId } = await call<{ importId: string }>(runtime, to, 'ImportBegin', begin, () =>
    beginTurnImport(userData(), { ...begin, owner: LOCAL_OWNER })
  )
  try {
    for (const file of manifest.files) {
      await copyFile(runtime, { ref, turn: manifest.turn, file, importId, from, to })
    }
    const commit = { ...ref, importId, manifest }
    await call(runtime, to, 'ImportCommit', commit, () =>
      commitTurnImport(userData(), { ...commit, owner: LOCAL_OWNER })
    )
    return { ...relayedOf(manifest), copied: true, heldTurn: target.manifest?.turn ?? null }
  } catch (error) {
    const abort = { ...ref, importId }
    await call(runtime, to, 'ImportAbort', abort, () =>
      abortTurnImport({ ...abort, owner: LOCAL_OWNER }).then(() => ({ ok: true }))
    ).catch(() => undefined)
    throw error
  }
}

async function copyFile(
  runtime: OrcaRuntimeService,
  args: {
    ref: ArchiveTurnRef
    turn: number
    file: SessionArchiveFile
    importId: string
    from: ArchiveHost
    to: ArchiveHost
  }
): Promise<void> {
  const { ref, turn, file, importId, from, to } = args
  let offset = 0
  while (offset < file.bytes) {
    const read = { ...ref, turn, path: file.path, offset }
    const chunk = await withRetries(() =>
      call<{ contentBase64: string; eof: boolean }>(runtime, from, 'Read', read, () =>
        readTurnChunk(userData(), read)
      )
    )
    const length = Buffer.byteLength(chunk.contentBase64, 'base64')
    // A source that sends nothing, or more than the file holds, would never finish.
    if (length === 0 || offset + length > file.bytes) {
      throw new Error(`The source sent a broken chunk of ${file.path}.`)
    }
    const write = { ...ref, importId, path: file.path, offset, contentBase64: chunk.contentBase64 }
    const written = await withRetries(() =>
      call<{ size: number }>(runtime, to, 'ImportChunk', write, () =>
        writeTurnChunk({ ...write, owner: LOCAL_OWNER })
      )
    )
    // The target says how much it holds: a chunk whose answer was lost is not sent twice.
    if (written.size <= offset || written.size > file.bytes) {
      throw new Error(`The target holds an unexpected size of ${file.path}.`)
    }
    offset = written.size
  }
}

/** The turn a move continues from, and the project its worker was started in. */
export type RelayedTurn = {
  turn: number
  repoSelector: string | null
  /** Untracked paths the archive left on the source (secret-looking or too large). */
  leftBehind: string[]
  /** What git content was not carried at all (submodules, LFS objects). */
  uncarried: string[]
}

function relayedOf(
  manifest: Pick<SessionArchiveManifest, 'turn' | 'repoSelector' | 'repo'>
): RelayedTurn {
  return {
    turn: manifest.turn,
    repoSelector: manifest.repoSelector ?? null,
    leftBehind: manifest.repo.excluded,
    uncarried: manifest.repo.uncarried
  }
}

/**
 * Copies the newest turn to the target and returns it. A lost source (null) is read from
 * whichever host holds it; null when no turn of it was archived.
 */
export async function relayTurnForMove(
  runtime: OrcaRuntimeService,
  ref: ArchiveTurnRef,
  source: ArchiveHost | null,
  to: ArchiveHost
): Promise<RelayedTurn | null> {
  if (source) {
    return relayLatestTurn(runtime, ref, source, to)
  }
  const from = await archiveHolder(runtime, ref, [to, ARCHIVE_HERE]).catch((error: unknown) => {
    // Starting over is safe only for a worker that never ended a turn: nothing of it is lost.
    if (
      error instanceof OrchestrationError &&
      error.code === 'session_archive_missing' &&
      !reportedFromWorker(runtime, ref.dispatchId)
    ) {
      return null
    }
    throw error
  })
  return from ? relayLatestTurn(runtime, ref, from, to) : null
}

/** Any mail of the worker reached its Run: it ended a turn, so its work may be on the lost host. */
function reportedFromWorker(runtime: OrcaRuntimeService, dispatchId: string): boolean {
  // The recorded sender covers every imported item; the payload and report cover older rows.
  const row = runtime
    .getOrchestrationDb()
    .db.prepare(
      `SELECT 1 WHERE
         EXISTS (SELECT 1 FROM message_dispatch_provenance WHERE dispatch_id = ?1)
         OR EXISTS (SELECT 1 FROM remote_dispatches
                     WHERE dispatch_id = ?1 AND last_report IS NOT NULL)
         OR EXISTS (SELECT 1 FROM messages
                     WHERE to_handle LIKE 'run:%' AND from_handle != 'orca'
                       AND CASE WHEN json_valid(payload)
                                THEN json_extract(payload, '$.dispatchId') END = ?1)`
    )
    .get(dispatchId)
  return row !== undefined
}

/** The first host that can read a whole archived turn of the Dispatch. */
export async function archiveHolder(
  runtime: OrcaRuntimeService,
  ref: ArchiveTurnRef,
  hosts: readonly ArchiveHost[]
): Promise<ArchiveHost> {
  for (const host of hosts) {
    const described = await describe(runtime, host, ref).catch(() => null)
    if (described?.manifest) {
      return host
    }
  }
  throw new OrchestrationError(
    'session_archive_missing',
    `No reachable host holds an archived turn of Dispatch ${ref.dispatchId}. No effects were applied.`,
    { effectsApplied: false }
  )
}

/** The project a worker's newest archived turn names, read where it ran; null when none is read. */
export async function archivedRepoSelector(
  runtime: OrcaRuntimeService,
  ref: ArchiveTurnRef,
  host: ArchiveHost
): Promise<string | null> {
  const described = await describe(runtime, host, ref).catch(() => null)
  return described?.manifest?.repoSelector ?? null
}

async function describe(
  runtime: OrcaRuntimeService,
  host: ArchiveHost,
  ref: ArchiveTurnRef
): Promise<Described> {
  const answer = await call<{ rootId: string; manifest: unknown }>(
    runtime,
    host,
    'Describe',
    ref,
    () => describeLatestTurn(userData(), ref)
  )
  const manifest = answer.manifest === null ? null : SessionArchiveManifest.parse(answer.manifest)
  return { rootId: answer.rootId, manifest }
}

async function withRetries<T>(run: () => Promise<T>): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < CHUNK_TRIES; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)))
    }
  }
  throw last
}

async function call<T>(
  runtime: OrcaRuntimeService,
  host: ArchiveHost,
  step: Step,
  params: ArchiveStepParams,
  local: () => Promise<unknown>
): Promise<T> {
  const answer: unknown =
    host.kind === 'here'
      ? await local()
      : await callRemoteOwnedServer(runtime, host.link, {
          method: `orchestration.sessionArchive${step}`,
          params,
          timeoutMs: CALL_TIMEOUT_MS,
          whileLink: ['open']
        })
  if (typeof answer !== 'object' || answer === null) {
    throw new Error(`The session archive ${step} step answered nothing.`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each step's answer shape is fixed by its handler in session-archive-transfer-methods.ts.
  return answer as T
}

function userData(): string {
  return getAppEnvironment().getPath('userData')
}
