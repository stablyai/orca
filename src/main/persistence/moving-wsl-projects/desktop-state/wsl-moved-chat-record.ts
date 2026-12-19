// Moved projects' own record, so their chats outlive the retained rows; older builds never read it.
import { join } from 'node:path'
import type {
  WslMovedProject,
  WslMovedProjectKind
} from '../../../../shared/wsl-move/wsl-moved-project'
import { isRecord } from '../../../../shared/orcad-migration/orcad-migration-manifest-fields'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable
} from '../../../filesystem/durable-file-write'
import {
  markWslMovedChatRecordUnreadable,
  rememberWslMovedChatRecord
} from './wsl-moved-chat-record-lookup'
import { stringifyJsonWithinByteLimit } from '../../../../shared/json-stream/node-bounded-json-stringify'

export const WSL_MOVED_CHAT_RECORD_FILE = 'wsl-moved-chat-projects.json'
const RECORD_VERSION = 1
const MAX_RECORD_BYTES = 512 * 1024

export function wslMovedChatRecordPath(userDataPath: string): string {
  return join(userDataPath, WSL_MOVED_CHAT_RECORD_FILE)
}

function parseProject(value: unknown): WslMovedProject | null {
  if (!isRecord(value)) {
    return null
  }
  const { kind, id, displayName, path, distro } = value
  if (
    (kind !== 'repo' && kind !== 'folder') ||
    typeof id !== 'string' ||
    !id ||
    typeof displayName !== 'string' ||
    typeof path !== 'string' ||
    typeof distro !== 'string' ||
    !distro
  ) {
    return null
  }
  return { kind, id, displayName, path, distro }
}

/** Why a record could not be read; only `damaged` (not JSON, or not a record at all) is repairable. */
export type WslMovedChatRecordFailure = 'io' | 'damaged' | 'version' | 'entry'

export type WslMovedChatRecordRead =
  | { projects: WslMovedProject[] }
  | { failure: WslMovedChatRecordFailure; error: unknown; raw?: string }

/** Reads without touching the lookup; a missing file is an empty record. */
export async function readWslMovedChatRecordFile(
  userDataPath: string
): Promise<WslMovedChatRecordRead> {
  let raw: string
  try {
    const read = await readNodeFileWithinLimit(
      wslMovedChatRecordPath(userDataPath),
      MAX_RECORD_BYTES,
      {
        regularFileOnly: true
      }
    )
    raw = read.buffer.toString('utf8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { projects: [] } : { failure: 'io', error }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { failure: 'damaged', error, raw }
  }
  // Shape first: whatever its version, a record without a projects list is no record.
  if (!isRecord(parsed) || !Array.isArray(parsed.projects)) {
    return { failure: 'damaged', error: new Error('unexpected shape'), raw }
  }
  // Never rewrite a newer record, or one whose entries a newer build may have written.
  if (parsed.version !== RECORD_VERSION) {
    return { failure: 'version', error: new Error(`unsupported version ${String(parsed.version)}`) }
  }
  const projects: WslMovedProject[] = []
  for (const entry of parsed.projects) {
    const project = parseProject(entry)
    if (!project) {
      return { failure: 'entry', error: new Error('unparseable entry') }
    }
    projects.push(project)
  }
  return { projects }
}

/** The recorded projects; [] when none were recorded, null when the file cannot be read. */
export async function readWslMovedChatRecord(
  userDataPath: string
): Promise<WslMovedProject[] | null> {
  const read = await readWslMovedChatRecordFile(userDataPath)
  if ('projects' in read) {
    rememberWslMovedChatRecord(read.projects)
    return read.projects
  }
  console.warn(`[wsl-move] The moved chats record is unreadable (${read.failure}):`, read.error)
  markWslMovedChatRecordUnreadable()
  return null
}

const sweptTemps = new Set<string>()

/** Durable before it returns, so a later row cleanup cannot outrun it. */
export async function writeWslMovedChatRecord(
  userDataPath: string,
  projects: readonly WslMovedProject[]
): Promise<void> {
  const { serialized } = stringifyJsonWithinByteLimit(
    { version: RECORD_VERSION, projects },
    MAX_RECORD_BYTES
  )
  const path = wslMovedChatRecordPath(userDataPath)
  if (!sweptTemps.has(path)) {
    sweptTemps.add(path)
    // A crashed write's temp; the age spares another instance still writing.
    await removeStaleDurableWriteTempFiles(path, { minimumAgeMs: 60_000 })
  }
  await writeFileDurable(durableWriteTempPath(path), path, serialized, 0o600)
  rememberWslMovedChatRecord(projects)
}

/** Before any runtime reader: headless sessions never run the renderer's listing that reads it. */
export async function loadWslMovedChatRecord(userDataPath: string): Promise<void> {
  await readWslMovedChatRecord(userDataPath)
}

export function wslMovedRecordKey(project: { kind: WslMovedProjectKind; id: string }): string {
  return `${project.kind}:${project.id}`
}

export function sameWslMovedProjects(
  left: readonly WslMovedProject[],
  right: readonly WslMovedProject[]
): boolean {
  return (
    left.length === right.length &&
    left.every((project, index) => {
      const other = right[index]
      return (
        project.kind === other.kind &&
        project.id === other.id &&
        project.displayName === other.displayName &&
        project.path === other.path &&
        project.distro === other.distro
      )
    })
  )
}

export type WslMovedChatRecordInputs = {
  /** What the retained rows and the move journal say today. */
  derived: readonly WslMovedProject[]
  /** `wslMovedRecordKey`s of the local rows a move can retain, moved or not. */
  localRowKeys: ReadonlySet<string>
  /** False when the move journal cannot be read, so `derived` proves nothing about release. */
  fenceReadable: boolean
  /** Whether the readable journal still names the project host-owned, row or not. */
  journalHostOwns: (project: WslMovedProject) => boolean
  recorded: readonly WslMovedProject[]
}

/**
 * `listed`: a project with a local row lists exactly as its row says (released or unreadable
 * journal: not at all); only one whose row is gone lists from the record. `persisted`: the record
 * keeps every moved project, and drops one only when a readable journal proves it released: its
 * row says so, or, row gone, the journal no longer names it (an undo, then the row's removal).
 */
export function reconcileWslMovedChatRecord(inputs: WslMovedChatRecordInputs): {
  listed: WslMovedProject[]
  persisted: WslMovedProject[]
} {
  const derivedKeys = new Set(inputs.derived.map(wslMovedRecordKey))
  const rest = inputs.recorded.filter((project) => !derivedKeys.has(wslMovedRecordKey(project)))
  const rowless = rest.filter(
    (project) =>
      !inputs.localRowKeys.has(wslMovedRecordKey(project)) &&
      (!inputs.fenceReadable || inputs.journalHostOwns(project))
  )
  return {
    listed: [...inputs.derived, ...rowless],
    persisted: [...inputs.derived, ...(inputs.fenceReadable ? rowless : rest)]
  }
}
