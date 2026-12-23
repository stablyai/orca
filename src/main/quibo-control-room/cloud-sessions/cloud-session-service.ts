import { isDeepStrictEqual } from 'node:util'
import type { QuiboCloudSession } from '../../../shared/quibo/cloud-session'
import { readCloudSessionWork, type CloudSessionWork } from './cloud-session-github'
import {
  listCloudSessionRecords,
  saveCloudSessionRecord,
  type CloudSessionRecord
} from './cloud-session-store'

// Why: every open Quibo window polls this; GitHub is asked at most once a minute per repository.
const GITHUB_REFRESH_MS = 60_000

type WorkRead = { key: string; at: number; work: Promise<Map<string, CloudSessionWork> | null> }
const lastReadByRepo = new Map<string, WorkRead>()
/** Merged pull requests asked about once for their checks and reviews, by session id. */
const askedMerged = new Set<string>()

function readWork(
  repo: string,
  records: readonly CloudSessionRecord[]
): Promise<Map<string, CloudSessionWork> | null> {
  const key = records.map((record) => record.id).join()
  const last = lastReadByRepo.get(repo)
  if (last?.key === key && Date.now() - last.at < GITHUB_REFRESH_MS) {
    return last.work
  }
  const work = readCloudSessionWork(repo, records).catch(() => null)
  lastReadByRepo.set(repo, { key, at: Date.now(), work })
  return work
}

/** What GitHub shows now. A merged PR stays merged; anything else it cannot confirm is unknown. */
export function withCloudSessionWork(
  record: CloudSessionRecord,
  work: ReadonlyMap<string, CloudSessionWork> | null
): CloudSessionRecord {
  const found = work?.get(record.id)
  if (found) {
    return { ...record, ...found }
  }
  return record.status === 'merged'
    ? record
    : { ...record, status: 'unknown', pullRequest: undefined }
}

async function refreshRepoRecords(
  repo: string | null,
  records: readonly CloudSessionRecord[]
): Promise<CloudSessionRecord[]> {
  const settled = records.every(
    ({ id, status, pullRequest }) =>
      status === 'merged' && (pullRequest !== undefined || askedMerged.has(id))
  )
  const work = repo && !settled ? await readWork(repo, records) : null
  if (work) {
    records.filter(({ status }) => status === 'merged').forEach(({ id }) => askedMerged.add(id))
  }
  return Promise.all(
    records.map(async (record) => {
      const next = withCloudSessionWork(record, work)
      if (
        next.status !== record.status ||
        next.branch !== record.branch ||
        next.prNumber !== record.prNumber ||
        !isDeepStrictEqual(next.pullRequest, record.pullRequest)
      ) {
        // A failed save only costs a new read next time.
        await saveCloudSessionRecord(next).catch(() => {})
      }
      return next
    })
  )
}

export async function listQuiboCloudSessions(): Promise<QuiboCloudSession[]> {
  const byRepo = Map.groupBy(await listCloudSessionRecords(), (record) => record.repo)
  const refreshed = await Promise.all(
    [...byRepo].map(([repo, records]) => refreshRepoRecords(repo, records))
  )
  return refreshed.flat().sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
}
