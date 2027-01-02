import { isVibeSourceAccessDenied } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-session-error'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type SyncDatabase from '../../sqlite/sync-database'
import { isVibeLedgerName, vibeUsageHash } from './live-usage-index'

export async function legacyDirectoryStamp(root: string): Promise<string | null> {
  try {
    const info = await stat(root, { bigint: true })
    return [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    if (isVibeSourceAccessDenied(error)) {
      return null
    }
    throw error
  }
}

export async function readLegacyNames(root: string, stamp: string): Promise<string[] | null> {
  if (stamp === 'absent') {
    return []
  }
  try {
    return (await readdir(root)).filter(isVibeLedgerName)
  } catch (error) {
    if (isDefinitiveAbsence(error) || isVibeSourceAccessDenied(error)) {
      return null
    }
    throw error
  }
}

// COMPAT(vibe-usage-v1): v1 has no change journal. Compare names after a rename, loading only changed hash prefixes.
export function planLegacyMembership(db: SyncDatabase, names: string[], first: boolean) {
  const grouped = new Map<string, string[]>()
  for (const name of names) {
    const prefix = name.slice(0, 2)
    const group = grouped.get(prefix) ?? []
    group.push(name)
    grouped.set(prefix, group)
  }
  const saved = new Map(
    db
      .prepare('SELECT prefix,digest FROM legacy_buckets')
      .all()
      .map((row) => [String(row.prefix), String(row.digest)])
  )
  const prefixes = new Set([...grouped.keys(), ...saved.keys()])
  const buckets: { prefix: string; digest: string | undefined; members: string }[] = []
  for (const prefix of prefixes) {
    const group = grouped.get(prefix) ?? []
    const digest = group.length ? vibeUsageHash(group.sort().join('')) : undefined
    if (first || digest !== saved.get(prefix)) {
      buckets.push({ prefix, digest, members: JSON.stringify(group) })
    }
  }
  const orderedNames = [...grouped.keys()].sort().flatMap((prefix) => grouped.get(prefix)!)
  return { names: new Set(orderedNames), orderedNames, buckets }
}

export function newLegacyPaths(
  db: SyncDatabase,
  plan: ReturnType<typeof planLegacyMembership>,
  limit: number
) {
  const paths: string[] = []
  const select = db.prepare(`SELECT value FROM json_each(?) AS listed
    WHERE NOT EXISTS (SELECT 1 FROM legacy WHERE path=listed.value) LIMIT ?`)
  for (const { members } of plan.buckets) {
    for (const row of select.all(members, limit - paths.length)) {
      paths.push(String(row.value))
    }
    if (paths.length === limit) {
      break
    }
  }
  return paths
}

export function updateLegacyMembership(
  db: SyncDatabase,
  root: string,
  plan: ReturnType<typeof planLegacyMembership>,
  first: boolean
) {
  const dirty = new Set<string>()
  // Earlier SQLite mirrors keyed observations by absolute path.
  if (first) {
    const active = plan.names
    for (const row of db.prepare('SELECT path,session_id FROM legacy').all()) {
      const path = String(row.path)
      const name = basename(path)
      if (path === name && active.has(name)) {
        continue
      }
      if (dirname(path) === root && active.has(name)) {
        db.prepare('UPDATE legacy SET path=? WHERE path=?').run(name, path)
      } else {
        db.prepare('DELETE FROM legacy WHERE path=?').run(path)
        if (typeof row.session_id === 'string') {
          dirty.add(row.session_id)
        }
      }
    }
  }
  for (const { prefix, digest, members } of plan.buckets) {
    const removed = db
      .prepare(`DELETE FROM legacy WHERE path>=? AND path<?
      AND path NOT IN (SELECT value FROM json_each(?)) RETURNING session_id`)
      .all(prefix, `${prefix}g`, members)
    for (const row of removed) {
      if (typeof row.session_id === 'string') {
        dirty.add(row.session_id)
      }
    }
    db.prepare(`INSERT OR IGNORE INTO legacy(path,fingerprint)
      SELECT value,'' FROM json_each(?)`).run(members)
    if (digest) {
      db.prepare('INSERT OR REPLACE INTO legacy_buckets(prefix,digest) VALUES(?,?)').run(
        prefix,
        digest
      )
    } else {
      db.prepare('DELETE FROM legacy_buckets WHERE prefix=?').run(prefix)
    }
  }
  return dirty
}
