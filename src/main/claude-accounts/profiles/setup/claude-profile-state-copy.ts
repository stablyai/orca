import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { updateClaudeGlobalConfig } from '../../../claude/configuration/claude-folder-trust-file'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
import { readClaudeProfileObject } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import {
  nextCopiedServers,
  readCopiedServers,
  saveCopiedServers
} from './claude-profile-copied-servers'
import {
  malformedProjectRecords,
  mergeClaudeProfileState,
  recordClaudeProfileState,
  retireClaudeProfileState,
  unionClaudeProfileStateRecords,
  selectSharedClaudeProfileState,
  type ClaudeProfileStateRecord
} from './claude-profile-state'

function isStateRecord(value: unknown): value is ClaudeProfileStateRecord {
  return typeof value === 'object' && value !== null && 'keys' in value
}

async function readStateRecord(path: string): Promise<ClaudeProfileStateRecord | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return isStateRecord(parsed) ? parsed : null
  } catch {
    // Without a record nothing is retired; the next write starts one.
    return null
  }
}

/** Merge shared state into the profile, retiring what only the previous source gave. */
export async function copyClaudeProfileState(
  source: string,
  target: string,
  recordPath: string,
  copiedServersPath: string
): Promise<ClaudeProfileSurfaceOutcome> {
  const existing = lstatIfPresent(target)
  if (existing?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude state is unreadable')
  }
  const previous = await readStateRecord(recordPath)
  if (input.kind === 'absent' && (!previous || !existing)) {
    return 'absent'
  }
  const personal = input.kind === 'present' ? input.value : {}
  const shared = selectSharedClaudeProfileState(personal)
  const copiedServers = await readCopiedServers(copiedServersPath)
  const nextCopied = nextCopiedServers(copiedServers, personal, shared)
  const malformed = previous ? malformedProjectRecords(previous, personal) : {}
  const given = recordClaudeProfileState(shared)
  const record = { ...given, projects: { ...given.projects, ...malformed } }
  const retirable = previous && {
    ...previous,
    projects: Object.fromEntries(
      Object.entries(previous.projects).filter(([path]) => !Object.hasOwn(malformed, path))
    )
  }
  const writeRecord = async (value: ClaudeProfileStateRecord): Promise<void> => {
    const staged = `${recordPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(staged, `${JSON.stringify(value)}\n`, { mode: 0o600 })
      await renameFileWithWindowsRetryAsync(staged, recordPath)
    } finally {
      await rm(staged, { force: true })
    }
  }
  // Recorded before the merge, so an interruption still lets a later switch retire either source.
  const pending = previous ? unionClaudeProfileStateRecords(previous, record) : record
  if (JSON.stringify(previous) !== JSON.stringify(pending)) {
    await writeRecord(pending)
  }
  const saveRecord = async (outcome: ClaudeProfileSurfaceOutcome) => {
    if (JSON.stringify(pending) !== JSON.stringify(record)) {
      await writeRecord(record)
    }
    return outcome
  }
  if (!existing) {
    const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
      const config = mergeClaudeProfileState({}, shared, copiedServers, nextCopied)
      writeFileSync(staged, `${JSON.stringify(config, null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600
      })
      // Publish atomically without replacing a file Claude created concurrently.
      if (publishFileWithoutOverwrite(staged, target)) {
        await saveCopiedServers(copiedServersPath, copiedServers, nextCopied)
        return await saveRecord('synced')
      }
    } finally {
      rmSync(staged, { force: true })
    }
  }
  // Preserve keys Claude added only in this account folder; drop what only the old source gave.
  const outcome = await updateClaudeGlobalConfig(target, (current) => {
    const retired = retirable ? retireClaudeProfileState(current, retirable, shared) : current
    const config = mergeClaudeProfileState(retired, shared, copiedServers, nextCopied)
    return JSON.stringify(config) === JSON.stringify(current)
      ? { kind: 'unchanged' }
      : { kind: 'changed', config }
  })
  if (outcome === 'locked' || outcome === 'unreadable' || outcome === 'missing-config') {
    throw new ClaudeProfileSurfaceError(
      outcome === 'locked' ? 'locked' : 'unreadable',
      `Profile Claude state is ${outcome}`
    )
  }
  await saveCopiedServers(copiedServersPath, copiedServers, nextCopied)
  return saveRecord(outcome === 'updated' ? 'merged' : 'unchanged')
}
