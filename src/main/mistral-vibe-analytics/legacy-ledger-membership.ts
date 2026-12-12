import { readdir, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type SyncDatabase from '../sqlite/sync-database'
import { isVibeLedgerName, vibeUsageHash } from './live-usage-index'

export async function legacyDirectoryStamp(root: string): Promise<string> {
  try {
    const info = await stat(root, { bigint: true })
    return [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
}

export async function readLegacyNames(root: string, stamp: string): Promise<string[]> {
  if (stamp === 'absent') {
    return []
  }
  try {
    return (await readdir(root)).filter(isVibeLedgerName)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

// v1 has no change journal. Compare names once after a rename, loading only changed hash prefixes.
export function updateLegacyMembership(
  db: SyncDatabase,
  root: string,
  names: string[],
  first: boolean
) {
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
  const dirty = new Set<string>()
  let membershipChanged = false
  // Earlier SQLite mirrors keyed observations by absolute path.
  if (first) {
    const active = new Set(names)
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
  const prefixes = new Set([...grouped.keys(), ...saved.keys()])
  for (const prefix of prefixes) {
    const group = grouped.get(prefix) ?? []
    const digest = group.length ? vibeUsageHash(group.sort().join('')) : undefined
    if (!first && digest === saved.get(prefix)) {
      continue
    }
    const members = JSON.stringify(group)
    const removed = db
      .prepare(`DELETE FROM legacy WHERE path>=? AND path<?
      AND path NOT IN (SELECT value FROM json_each(?)) RETURNING session_id`)
      .all(prefix, `${prefix}g`, members)
    for (const row of removed) {
      if (typeof row.session_id === 'string') {
        dirty.add(row.session_id)
      }
    }
    const added = db
      .prepare(`INSERT OR IGNORE INTO legacy(path,fingerprint)
      SELECT value,'' FROM json_each(?)`)
      .run(members)
    if (removed.length || added.changes) {
      membershipChanged = true
    }
    if (digest) {
      db.prepare('INSERT OR REPLACE INTO legacy_buckets(prefix,digest) VALUES(?,?)').run(
        prefix,
        digest
      )
    } else if (saved.has(prefix)) {
      db.prepare('DELETE FROM legacy_buckets WHERE prefix=?').run(prefix)
    }
  }
  return { dirty, membershipChanged }
}
