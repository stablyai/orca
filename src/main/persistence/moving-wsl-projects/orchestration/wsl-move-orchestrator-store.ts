/**
 * The orchestrator's per-distro records, in their own sidecar: older builds rewrite orca-data.json
 * without fields they do not know. A file that cannot be read now is never replaced, as it may
 * hold a distro's decline; the move journal stays the source of truth for any move itself.
 */
import { readFileSync, renameSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeDurableSecureJsonFile } from '#shared/secure-storage/secure-file'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import {
  WSL_MOVE_OPEN_TERMINAL_NAME_MAX,
  WSL_MOVE_OPEN_TERMINALS_MAX,
  type WslMoveOrchestratorRecord
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import {
  parkReason,
  wslMoveOrchestratorNoticeSchema,
  wslMoveOrchestratorToldSkippedSchema,
  wslMoveUnlistedWorkspacesSchema
} from './wsl-move-orchestrator-notice-schema'
import { knownWslMoveCauses } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import type { WslMoveOrchestratorLoad } from './wsl-move-orchestrator-ports'

const FILE_NAME = 'wsl-move-orchestrator.json'

const blockerSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum([
      'agent-working',
      'process-running',
      'agent-not-resumable',
      'unverifiable',
      'automation-running',
      'dispatch-running',
      'scrollback-too-large'
    ]),
    ids: z.array(z.string()),
    actions: z.array(z.enum(['wait', 'end', 'skip-project', 'clear-scrollback'])),
    chats: z
      .array(
        z.object({ sessionId: z.string(), workspaceId: z.string(), title: z.string().nullable() })
      )
      .optional(),
    waitingIds: z.array(z.string()).optional(),
    causes: z
      .record(z.string(), z.unknown())
      .transform(knownWslMoveCauses)
      .optional()
      .catch(undefined)
  })
)

/** A record this build cannot parse but whose distro it can name: kept, and left to the user. */
function namesDistro(value: unknown): boolean {
  const distro =
    typeof value === 'object' && value !== null && 'distro' in value ? value.distro : null
  return typeof distro === 'string' && distro.length > 0
}

const openTerminalsSchema = lazyZodSchema(() =>
  z
    .array(z.string().max(WSL_MOVE_OPEN_TERMINAL_NAME_MAX))
    .max(WSL_MOVE_OPEN_TERMINALS_MAX)
    .optional()
    .catch(undefined)
)

const stateSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('idle') }),
    z.object({ kind: z.literal('pending') }),
    z.object({
      kind: z.literal('deferred'),
      blockers: z.array(blockerSchema),
      rechecks: z.number().int().nonnegative().default(0)
    }),
    z.object({
      kind: z.literal('moving'),
      waits: z.number().int().nonnegative().optional().catch(undefined),
      retries: z.number().int().nonnegative().optional().catch(undefined)
    }),
    z.object({ kind: z.literal('waiting-for-host'), migrationId: z.string() }),
    z.object({
      kind: z.literal('backoff'),
      nextAttemptAt: z.number(),
      reason: z.string(),
      waits: z.number().int().nonnegative().optional(),
      retries: z.number().int().nonnegative().optional().catch(undefined),
      error: z.string().max(2_000).optional().catch(undefined),
      detail: z.string().max(200).optional().catch(undefined),
      openTerminals: openTerminalsSchema,
      openTerminalsMore: z.number().int().positive().optional().catch(undefined),
      hostSetup: z.literal(true).optional().catch(undefined)
    }),
    z.object({
      kind: z.literal('parked'),
      reason: parkReason(),
      until: z.number().optional(),
      cause: z.enum(['released-here', 'removed', 'not-asked']).optional(),
      stateLost: z.literal(true).optional(),
      conflictPath: z.string().max(4_096).optional().catch(undefined),
      openTerminals: openTerminalsSchema,
      openTerminalsMore: z.number().int().positive().optional().catch(undefined)
    }),
    z.object({
      kind: z.literal('done'),
      migrationId: z.string(),
      nextCheckAt: z.number().optional(),
      waits: z.number().int().nonnegative().optional()
    }),
    z.object({ kind: z.literal('distro-gone') }),
    z.object({
      kind: z.literal('distro-replaced'),
      unreachable: z.literal(true).optional().catch(undefined),
      error: z.string().max(2_000).optional().catch(undefined),
      failed: z
        .enum(['folders-unreadable', 'registry-unreadable', 'move-running', 'window-not-saved'])
        .optional()
        .catch(undefined)
    }),
    // Older builds' Restore offer for a replaced distro: the Restore is retired, so it offers the new host instead.
    z.object({ kind: z.literal('restore-offered') }).transform(() => ({
      kind: 'distro-replaced' as const
    }))
  ])
)

const recordSchema = lazyZodSchema(() =>
  z.object({
    distro: z.string().min(1),
    state: stateSchema,
    attempts: z.number().int().nonnegative(),
    appVersion: z.string(),
    oneMoreTryUsed: z
      .union([z.literal(true), z.literal('cut-off')])
      .optional()
      .catch(undefined),
    lostMove: z.string().optional().catch(undefined),
    failing: z
      .object({
        tries: z.number().int().nonnegative(),
        since: z.number(),
        last: z.number(),
        checks: z.literal(true).optional().catch(undefined),
        passed: z.enum(['check', 'move']).optional().catch(undefined),
        hostSetup: z.literal(true).optional().catch(undefined)
      })
      .optional()
      .catch(undefined),
    updatedAt: z.number(),
    // An answer this build can't read is dropped, never the record; the parked state still holds.
    answer: z
      .discriminatedUnion('choice', [
        z.object({ choice: z.literal('not-now'), until: z.number() }),
        z.object({ choice: z.literal('not-asked') })
      ])
      .nullable()
      .optional()
      .catch(undefined),
    // Telemetry only; lenient, so a bad value reads as absent rather than dropping the record.
    userAsked: z.literal(true).optional().catch(undefined),
    userAskedAt: z.number().finite().optional().catch(undefined),
    acceptedDistro: z
      .object({ migrationId: z.string(), distroGuid: z.string() })
      .optional()
      .catch(undefined),
    retakeAutomations: z.array(z.string()).max(1_000).optional().catch(undefined),
    notice: wslMoveOrchestratorNoticeSchema(),
    unlistedWorkspaces: wslMoveUnlistedWorkspacesSchema(),
    toldOf: parkReason().optional().catch(undefined),
    toldSkipped: wslMoveOrchestratorToldSkippedSchema(),
    newDistroProjects: z
      .object({
        projects: z
          .array(
            z.object({
              kind: z.enum(['repo', 'folder']),
              id: z.string(),
              name: z.string().max(500),
              path: z.string().max(4_096),
              folder: z.enum(['missing', 'present']),
              removed: z.literal(true).optional(),
              added: z.literal(true).optional()
            })
          )
          .max(500)
      })
      .optional()
      .catch(undefined)
  })
)

const fileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    distros: z.record(z.string(), z.unknown()),
    /** An unparseable file was set aside: hold every distro until those it may have declined are listed. */
    holdDistrosOnceListed: z.literal(true).optional()
  })
)

export function wslMoveOrchestratorStorePath(userDataPath: string): string {
  return join(userDataPath, FILE_NAME)
}

export type WslMoveOrchestratorStore = {
  load: () => WslMoveOrchestratorLoad
  save: (
    records: ReadonlyMap<string, WslMoveOrchestratorRecord>,
    holdDistrosOnceListed?: boolean
  ) => void
}

type SidecarRead =
  | { kind: 'missing' }
  | { kind: 'read-failed'; code: string }
  | { kind: 'corrupt' }
  | { kind: 'unsupported'; version: number }
  | { kind: 'readable'; distros: Record<string, unknown>; holdDistrosOnceListed?: true }

/** The sidecar's load and save; a newer build's record is written back as read. */
export function createWslMoveOrchestratorStore(
  userDataPath: string,
  now: () => number = Date.now
): WslMoveOrchestratorStore {
  const path = wslMoveOrchestratorStorePath(userDataPath)
  let kept: Record<string, unknown> = {}
  // A newer build's file stays newer for this process: never re-read it on each wake.
  let unsupported = false
  let lastWarning: string | null = null
  // Loads retry on each wake while unreadable: warn when the reason changes, not on every retry.
  const warnOnce = (message: string, detail?: unknown): void => {
    if (lastWarning !== message) {
      lastWarning = message
      console.warn(`[wsl-move] ${message}`, ...(detail === undefined ? [] : [detail]))
    }
  }
  const write = (distros: Record<string, unknown>, holdDistrosOnceListed?: boolean) =>
    writeDurableSecureJsonFile(path, {
      version: 1,
      distros,
      ...(holdDistrosOnceListed ? { holdDistrosOnceListed: true } : {})
    })
  const load = (): WslMoveOrchestratorLoad => {
    if (unsupported) {
      return { kind: 'unreadable' }
    }
    let read: SidecarRead
    try {
      read = parseSidecar(readFileSync(path, 'utf8'))
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      read = code === 'ENOENT' ? { kind: 'missing' } : { kind: 'read-failed', code }
    }
    if (read.kind === 'read-failed') {
      warnOnce(`Orchestrator state unreadable (${read.code}); automatic moves wait`)
      return { kind: 'unreadable' }
    }
    if (read.kind === 'unsupported') {
      // Left in place, not set aside: the newer build that wrote it reads it again after an
      // upgrade, and starting empty here would auto-move distros it recorded as declined.
      unsupported = true
      console.warn(`[wsl-move] Orchestrator state is version ${read.version}; automatic moves wait`)
      return { kind: 'unreadable' }
    }
    if (read.kind === 'corrupt') {
      // Unparseable bytes must not hold back persistence forever: set them aside and start empty.
      const aside = `${path}.corrupt-${now()}`
      try {
        renameSync(path, aside)
      } catch (error) {
        warnOnce('Could not set aside unparseable orchestrator state', error)
        return { kind: 'unreadable' }
      }
      console.warn(`[wsl-move] Unparseable orchestrator state set aside as ${aside}`)
      lastWarning = null
      kept = {}
      try {
        // Written now, so a restart before any save still holds every distro the file may have declined.
        write({}, true)
      } catch (error) {
        console.warn('[wsl-move] Could not record the hold after setting state aside', error)
      }
      return {
        kind: 'readable',
        records: new Map(),
        unknownKeys: new Set(),
        holdDistrosOnceListed: true
      }
    }
    lastWarning = null
    if (read.kind !== 'readable') {
      return { kind: 'missing' }
    }
    const records = new Map<string, WslMoveOrchestratorRecord>()
    kept = {}
    for (const [key, value] of Object.entries(read.distros)) {
      const record = recordSchema.safeParse(value)
      if (record.success) {
        records.set(wslMoveJournalKey(record.data.distro), record.data)
      } else if (namesDistro(value)) {
        // A newer build may add a reason, cause or blocker under version 1; dropping it could undo a decline.
        kept[key] = value
      }
    }
    return {
      kind: 'readable',
      records,
      unknownKeys: new Set(Object.keys(kept)),
      holdDistrosOnceListed: read.holdDistrosOnceListed === true
    }
  }
  const save: WslMoveOrchestratorStore['save'] = (records, holdDistrosOnceListed) => {
    // Once this build wrote its own record for a distro, a prune of it must not bring back the old.
    kept = Object.fromEntries(Object.entries(kept).filter(([key]) => !records.has(key)))
    write({ ...kept, ...Object.fromEntries(records) }, holdDistrosOnceListed)
  }
  return { load, save }
}

/**
 * The saved records, read without blocking, for a reader that may run before the orchestrator;
 * [] when there is no file, null when it can't be read, is corrupt, or is a newer build's.
 * `everyRecord`: null too when any record doesn't parse, since it may be a newer build's state.
 */
export async function readWslMoveOrchestratorRecords(
  userDataPath: string,
  { everyRecord = false }: { everyRecord?: boolean } = {}
): Promise<WslMoveOrchestratorRecord[] | null> {
  const saved = await readSavedWslMoveOrchestrator(userDataPath)
  return saved && !(everyRecord && saved.unknownKeys.length > 0) ? saved.records : null
}

/** As `readWslMoveOrchestratorRecords`, with the keys of the records that don't parse. */
export async function readSavedWslMoveOrchestrator(userDataPath: string): Promise<{
  records: WslMoveOrchestratorRecord[]
  unknownKeys: string[]
  holdDistrosOnceListed?: boolean
  missing?: true
} | null> {
  let text: string
  try {
    text = await readFile(wslMoveOrchestratorStorePath(userDataPath), 'utf8')
  } catch (error) {
    return errnoCodeOrUnknown(error) === 'ENOENT'
      ? { records: [], unknownKeys: [], missing: true }
      : null
  }
  const read = parseSidecar(text)
  if (read.kind !== 'readable') {
    return null
  }
  const records: WslMoveOrchestratorRecord[] = []
  const unknownKeys: string[] = []
  for (const [key, value] of Object.entries(read.distros)) {
    const record = recordSchema.safeParse(value)
    if (record.success) {
      records.push(record.data)
    } else {
      unknownKeys.push(key)
    }
  }
  return { records, unknownKeys, holdDistrosOnceListed: read.holdDistrosOnceListed === true }
}

function parseSidecar(text: string): SidecarRead {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { kind: 'corrupt' }
  }
  const version =
    typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : undefined
  if (typeof version === 'number' && version > 1) {
    return { kind: 'unsupported', version }
  }
  const file = fileSchema.safeParse(raw)
  return file.success ? { kind: 'readable', ...file.data } : { kind: 'corrupt' }
}
