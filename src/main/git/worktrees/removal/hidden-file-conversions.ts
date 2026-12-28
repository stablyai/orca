import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { openLocalRegularFile } from '../../../filesystem/local-file-io/local-regular-file-read'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'

const HASH_YIELD_BYTES = 256 * 1024
// The runner caps output before stripping WSL login banners and fences.
const CAPTURE_HEADROOM = 64 * 1024
const LEADING_WHITESPACE = /^[ \t]/
const MAX_LITERAL_PATHS = 4

export type FlaggedEntry = { mode: string; oid: string; size?: number; raw?: string }

// Ask only about changed paths. A normalizing clean filter can erase the very edit being checked.
export async function checkoutConversions(paths: string[], execution: GitExecOptions) {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', '--stdin', 'filter', 'ident', 'working-tree-encoding'],
    {
      ...execution,
      stdin: `${paths.join('\0')}\0`
    }
  )
  const fields = iterateNulDelimitedFields(stdout)
  const next = (): string | undefined => fields.next().value
  const ident = new Map<string, boolean>()
  const lfs = new Set<string>()
  const drivers = new Set<string>()
  const overrides: string[] = []
  // Bound the generated command line on Windows.
  let remaining = 8192
  for (const path of paths) {
    if (next() !== path || next() !== 'filter') {
      throw new Error('Incomplete hidden file attributes')
    }
    const driver = next()
    if (driver === undefined || next() !== path || next() !== 'ident') {
      throw new Error('Incomplete hidden file attributes')
    }
    const expandsId = next() === 'set'
    if (next() !== path || next() !== 'working-tree-encoding') {
      throw new Error('Incomplete hidden file attributes')
    }
    const encoding = next()
    if (expandsId) {
      ident.set(path, encoding === 'unspecified' || encoding === 'unset')
    }
    if (driver === 'lfs') {
      lfs.add(path)
    }
    // An explicit filter= selects the empty driver name.
    if (!drivers.has(driver)) {
      if (/[=\p{Cc}\uFFFD]/u.test(driver)) {
        throw new Error('Cannot override a selected filter during removal')
      }
      drivers.add(driver)
      for (const setting of ['process=', 'clean=', 'smudge=', 'required=false']) {
        const value = `filter.${driver}.${setting}`
        remaining -= value.length + 4
        if (remaining < 0) {
          throw new Error('Cannot override a selected filter during removal')
        }
        overrides.push('-c', value)
      }
    }
  }
  if (next() !== '' || !fields.next().done) {
    throw new Error('Incomplete hidden file attributes')
  }
  return { ident, lfs, overrides }
}

export async function matchesHiddenEntry(
  path: string,
  entry: FlaggedEntry,
  oid: string,
  conversions: Awaited<ReturnType<typeof checkoutConversions>> | null,
  execution: GitExecOptions
): Promise<boolean> {
  entry.raw ??= oid
  if (oid === entry.oid) {
    if (
      conversions?.ident.get(path) &&
      (await matchesHiddenFile('unexpanded-ident', path, entry, execution))
    ) {
      conversions.ident.delete(path)
    }
    return true
  }
  if (conversions?.lfs.has(path) && (await matchesHiddenFile('lfs', path, entry, execution))) {
    conversions.ident.delete(path)
    return true
  }
  return false
}

// Check the same raw bytes Git hashed without running an external filter.
async function matchesHiddenFile(
  check: 'lfs' | 'unexpanded-ident',
  path: string,
  entry: FlaggedEntry,
  execution: GitExecOptions
): Promise<boolean> {
  if (!entry.size || !entry.raw) {
    return false
  }
  execution.signal?.throwIfAborted()
  const { handle, stats } = await openLocalRegularFile(join(execution.cwd, path))
  try {
    if (stats.size !== entry.size) {
      return false
    }
    const algorithm = entry.oid.length === 64 ? 'sha256' : 'sha1'
    const raw = createHash(algorithm).update(`blob ${entry.size}\0`)
    const payload = check === 'lfs' ? createHash('sha256') : null
    let tail = ''
    const stream = handle.createReadStream({
      autoClose: false,
      signal: execution.signal,
      end: entry.size,
      highWaterMark: HASH_YIELD_BYTES
    })
    for await (const chunk of stream) {
      raw.update(chunk)
      if (payload) {
        payload.update(chunk)
      } else {
        // A freshly added CRLF file can have literal $Id$ until its first checkout.
        const text = tail + chunk.toString('latin1')
        if (text.includes('$Id:')) {
          return false
        }
        tail = text.slice(-3)
      }
    }
    if (raw.digest('hex') !== entry.raw) {
      return false
    }
    if (!payload) {
      return true
    }
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${payload.digest('hex')}\nsize ${entry.size}\n`
    return (
      createHash(algorithm).update(`blob ${pointer.length}\0${pointer}`).digest('hex') === entry.oid
    )
  } finally {
    await handle.close()
  }
}

// Git can collapse an edited $Id: ... $ back to $Id$. Confirm checkout restores the exact bytes.
export async function verifyIdent(
  paths: string[],
  flagged: Map<string, FlaggedEntry>,
  overrides: string[],
  execution: GitExecOptions
): Promise<string[]> {
  // --batch strips leading whitespace. Prefixing ./ instead changes which attribute rules match.
  const literal = paths.filter((path) => LEADING_WHITESPACE.test(path))
  if (literal.length > MAX_LITERAL_PATHS) {
    throw new Error('Cannot verify hidden files within removal limits')
  }
  const args = ['--no-replace-objects', ...overrides, 'cat-file', '--filters']
  const options = { ...execution, env: offlineGitEnv() }
  let hashed = 0
  const matchesRaw = async (bytes: Buffer, raw: string): Promise<boolean> => {
    const hash = createHash(raw.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`)
    for (let pos = 0; pos < bytes.length; pos += HASH_YIELD_BYTES) {
      if (hashed >= HASH_YIELD_BYTES) {
        await setImmediate(undefined, { signal: execution.signal })
        hashed = 0
      }
      const chunk = bytes.subarray(pos, pos + HASH_YIELD_BYTES)
      hash.update(chunk)
      hashed += chunk.length
    }
    return hash.digest('hex') === raw
  }
  for (const path of literal) {
    const entry = flagged.get(path)
    if (!entry?.raw || entry.size === undefined) {
      return [path]
    }
    const { stdout } = await gitExecFileAsyncBuffer([...args, `--path=${path}`, entry.oid], {
      ...options,
      maxBuffer: entry.size + CAPTURE_HEADROOM
    })
    if (stdout.length !== entry.size || !(await matchesRaw(stdout, entry.raw))) {
      return [path]
    }
  }
  const batch = paths.filter((path) => !LEADING_WHITESPACE.test(path))
  if (!batch.length) {
    return []
  }
  const { stdout } = await gitExecFileAsyncBuffer([...args, '--batch=%(objectname)'], {
    ...options,
    maxBuffer: batch.reduce(
      (limit, path) => limit + (flagged.get(path)?.size ?? 0) + 66,
      CAPTURE_HEADROOM
    ),
    stdin: batch.map((path) => `${flagged.get(path)?.oid} ${path}\n`).join('')
  })
  // Git reports the stored blob's length, so frame the converted bytes by the observed file size.
  let at = 0
  for (const path of batch) {
    const entry = flagged.get(path)
    if (!entry?.raw || entry.size === undefined) {
      return [path]
    }
    const from = at + entry.oid.length + 1
    const end = from + entry.size
    if (stdout.toString('utf8', at, from) !== `${entry.oid}\n` || stdout[end] !== 10) {
      return [path]
    }
    if (!(await matchesRaw(stdout.subarray(from, end), entry.raw))) {
      return [path]
    }
    at = end + 1
  }
  if (at !== stdout.length) {
    throw new Error('Incomplete checkout comparison')
  }
  return []
}
