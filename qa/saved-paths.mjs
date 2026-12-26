// what Orca saved on disk about the test projects, and what changed in their folders. No Orca code is used
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const FOLDER = 'qarekey'
/** one spelling for every way a path can be written: JSON escapes, URL encoding, letter case */
export const plain = (text) => {
  let out = text
  for (let i = 0; i < 2; i++) try { out = decodeURIComponent(out) } catch { break }
  return out.replace(/[\\/]+/g, '/').toLowerCase()
}
const folderEnd = '(?![a-z0-9_])(?!-(?!wt))'
const oldPath = (name) => new RegExp(`/?wsl(?:\\.localhost|\\$)?/qarun/mnt/c/${FOLDER}/${name}${folderEnd}`)
const newPath = (name) => new RegExp(`c:/${FOLDER}/${name}${folderEnd}`)

const keyOf = (row) => { try { const last = JSON.parse(row.part_key).at(-1); return last && !/qarekey|qamove/.test(plain(last)) ? ` ${last}` : '' } catch { return '' } }
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** reads a copy with its log: a running Orca can hold the file itself locked, and a copy never gets in its way */
function readCopy(file, read) {
  for (let left = 8; ; left--) {
    const folder = mkdtempSync(join(tmpdir(), 'qa-db-')), copy = join(folder, 'copy.db'); let db
    try {
      for (const end of ['', '-wal']) if (existsSync(file + end)) copyFileSync(file + end, copy + end)
      db = new DatabaseSync(copy); return read(db)
    } catch (error) {
      // the copy was made while Orca wrote
      if (!left) throw new Error(`${file}: ${error.message}`)
      pause(400)
    } finally { try { db?.close() } catch {} rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) }
  }
}
/** every saved text, with where it is: [place, text] */
export function savedTexts(files, folder = FOLDER) {
  const found = []
  const walk = (value, place) => {
    if (Array.isArray(value)) return value.forEach((item) => walk(item, `${place}[]`))
    if (typeof value === 'string') {
      if (/^\s*[[{]/.test(value)) try { return walk(JSON.parse(value), place) } catch {}
      // the first row of a split document is an object without its braces
      if (/^\s*"/.test(value)) try { return walk(JSON.parse(`{${value}}`), place) } catch {}
      return found.push([place, value])
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        const isPath = plain(key).includes(folder)
        if (isPath) found.push([`${place}.<key>`, key])
        walk(item, `${place}.${isPath ? '*' : key}`)
      }
    }
  }
  for (const file of files) {
    const name = file.split(/[\\/]/).pop()
    if (/\.json$/.test(name)) {
      const text = readFileSync(file, 'utf8')
      if (plain(text).includes(folder)) try { walk(JSON.parse(text), name) } catch { found.push([`${name} (not JSON)`, text]) }
      continue
    }
    if (!/\.(db|sqlite)$/.test(name)) continue
    const before = found.length
    readCopy(file, (db) => {
      found.length = before
      // a domain saved in parts leaves its old whole row behind; the parts are what counts
      const tables = new Set(db.prepare("select name from sqlite_master where type='table'").all().map((row) => row.name))
      const inParts = new Set(tables.has('profile_state_document_parts_meta') ? db.prepare('select domain from profile_state_document_parts_meta').all().map((row) => row.domain) : [])
      for (const { name: table } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all()) {
        for (const row of db.prepare(`select * from "${table}"`).iterate()) {
          if (table === 'profile_state_documents' && inParts.has(row.domain)) continue
          for (const [column, cell] of Object.entries(row)) {
            const text = cell instanceof Uint8Array ? Buffer.from(cell).toString('utf8') : cell
            if (typeof text === 'string' && (plain(text).includes(folder) || text.includes('DRAFT-'))) walk(text, `${name}:${table}${row.domain ? `(${row.domain}${keyOf(row)})` : ''}.${column}`)
          }
        }
      }
    })
  }
  return found
}
const places = (texts) => Object.entries(Object.groupBy(texts, ([place]) => place)).map(([place, all]) => `${place} x${all.length}`).sort()
/** where the old and the new path of a project are saved. Orca keeps an old id on purpose in `priorWorktreeIds` */
export function whereSaved(files, name) {
  const texts = savedTexts(files)
  const old = texts.filter(([, text]) => oldPath(name).test(plain(text)))
  return {
    old: places(old.filter(([place]) => !/priorWorktreeIds/.test(place) && /^profile-state\.db/.test(place))),
    oldElsewhere: places(old.filter(([place]) => !/priorWorktreeIds/.test(place) && !/^profile-state\.db/.test(place))),
    oldOnPurpose: old.filter(([place]) => /priorWorktreeIds/.test(place)).length,
    new: places(texts.filter(([, text]) => newPath(name).test(plain(text))))
  }
}

/** every file of a folder with its hash; the index is left out, Git rewrites times in it when it only looks */
export function snapshot(...folders) {
  const files = new Map()
  const walk = (root, dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) walk(root, file)
      else if (!/^index(\.lock)?$/.test(entry.name)) files.set(`${root.split(/[\\/]/).pop()}/${relative(root, file).replaceAll('\\', '/')}`, createHash('sha256').update(readFileSync(file)).digest('hex'))
    }
  }
  for (const folder of folders) if (existsSync(folder)) walk(folder, folder)
  return files
}
export function changes(before, after) {
  return {
    gone: [...before.keys()].filter((file) => !after.has(file)),
    added: [...after.keys()].filter((file) => !before.has(file)),
    changed: [...before.keys()].filter((file) => after.has(file) && after.get(file) !== before.get(file))
  }
}

/** the document text the split rows stand for, as Orca hashes it (from git-convert.mjs) */
function assembled(db, domain) { let out = '', open = [], opened = 0, n = 0, root; for (const { part_key, payload } of db.prepare('select part_key,payload from profile_state_document_parts where domain=? order by ordinal').all(domain)) { const path = JSON.parse(part_key); let c = 0; while (c < opened && c < path.length - 1 && open[c] === path[c]) c++; if (n === 0) { if (!path.length) { root = payload; n++; continue } out += '{' } else { if (root !== undefined) { out += `{${root}`; root = undefined } out += '}'.repeat(opened - c) + ',' } for (let i = c; i < path.length - 1; i++) out += JSON.stringify(path[i]) + ':{'; if (path.length) out += JSON.stringify(path.at(-1)) + ':'; out += payload; open = path; opened = Math.max(path.length - 1, 0); n++ } return n === 0 ? '{}' : root !== undefined ? root : out + '}'.repeat(opened + 1) }
/**
 * Orca must be closed. An elevated Orca is refused \\wsl.localhost\..\mnt\c when it adds a project, so u-* are
 * added as C:\ and their saved paths are rewritten here to the form users have (from git-convert.mjs).
 */
export function useSharePaths(files, log, letter = 'C') {
  let count = 0
  const drive = new RegExp(`${letter}:(/|\\\\+)qarekey(?:/|\\\\+)(u-\\w+)`, 'g')
  const swap = (text) => text.replace(drive, (_, slash, name) => { count++; const depth = slash === '/' ? (/^[[{]/.test(text) ? 2 : 1) : slash.length; return '\\'.repeat(2 * depth) + ['wsl.localhost', 'qarun', 'mnt', letter.toLowerCase(), FOLDER, name].join('\\'.repeat(depth)) })
  for (const file of files.filter((f) => /profile-state\.db$/.test(f))) {
    const db = new DatabaseSync(file), revision = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
    db.exec('begin')
    const split = db.prepare('select domain,content_hash from profile_state_document_parts_meta').all()
    const wrong = split.filter((meta) => sha(assembled(db, meta.domain)) !== meta.content_hash)
    if (wrong.length) throw new Error('SETUP: hash rule not understood for ' + wrong.map((meta) => meta.domain))
    db.prepare("update profile_state_meta set value=? where key='revision'").run(String(revision))
    for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all()) {
      const columns = db.prepare(`pragma table_info("${name}")`).all().map((column) => column.name)
      let rows; try { rows = db.prepare(`select rowid as rid__, * from "${name}"`).all() } catch { rows = db.prepare(`select * from "${name}"`).all() }
      for (const row of rows) {
        const set = {}
        for (const column of columns) if (typeof row[column] === 'string') { const next = swap(row[column]); if (next !== row[column]) { if (/^[[{]/.test(next)) JSON.parse(next); set[column] = next } }
        if (!Object.keys(set).length) continue
        if (row.rid__ === undefined) { log(`NOT REWRITTEN ${name}, no rowid`); continue }
        if ('payload' in set && columns.includes('content_hash')) set.content_hash = sha(set.payload)
        if (columns.includes('revision')) set.revision = revision
        log(`rewritten ${name} ${row.domain ?? ''} ${String(row.part_key ?? '').slice(0, 160)}: ${Object.keys(set).join()}`)
        const keys = Object.keys(set)
        db.prepare(`update "${name}" set ${keys.map((key) => `"${key}"=?`).join(',')} where rowid=?`).run(...keys.map((key) => set[key]), row.rid__)
      }
    }
    for (const meta of split) { const hash = sha(assembled(db, meta.domain)); if (hash !== meta.content_hash) db.prepare('update profile_state_document_parts_meta set content_hash=? where domain=?').run(hash, meta.domain) }
    db.exec('commit; pragma wal_checkpoint(truncate)'); db.close()
  }
  return count
}
