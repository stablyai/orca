import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { BOT_CHAT_RECORDS_DIRECTORY, BOT_CHAT_RESULTS } from '../../shared/bots/bot-chat-documents'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { writeLocalTextFileWithDiskPrecondition } from '../filesystem/local-file-io/local-disk-write-precondition'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { readResultsMarkdown } from './bot-results-list-markdown'

const INDEX_NAME = '.orca-chat-results.json'
const Index = lazyZodSchema(() =>
  z.object({
    entries: z.array(z.object({ key: z.string(), text: z.string(), at: z.number() })),
    seen: z.array(
      z.object({ path: z.string(), entries: z.array(z.tuple([z.string(), z.string()])) })
    )
  })
)

async function readRegularFile(path: string): Promise<{ text: string; mtime: number } | null> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile()) {
      throw new Error('Bot result list is not a regular file')
    }
    return { text: await readFile(path, 'utf8'), mtime: stat.mtimeMs }
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function legacyResultPaths(home: string): Promise<string[]> {
  const records = join(home, BOT_CHAT_RECORDS_DIRECTORY)
  const paths: string[] = []
  try {
    if ((await lstat(records)).isDirectory()) {
      for (const directory of await readdir(records, { withFileTypes: true })) {
        if (directory.isDirectory() && /^[a-zA-Z0-9_-]+$/u.test(directory.name)) {
          paths.push(join(records, directory.name, BOT_CHAT_RESULTS))
        }
      }
    }
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  }
  return paths.sort()
}

/** The caller serializes this with the bot home. Legacy result files are read only. */
export async function reconcileBotResults(home: string): Promise<string | null> {
  const path = join(home, BOT_CHAT_RESULTS)
  const indexPath = join(home, INDEX_NAME)
  const [root, persisted, legacyPaths] = await Promise.all([
    readRegularFile(path),
    readRegularFile(indexPath),
    legacyResultPaths(home)
  ])
  const index = persisted ? Index.parse(JSON.parse(persisted.text)) : { entries: [], seen: [] }
  const rootMarkdown = root ? readResultsMarkdown(path, root.text) : null
  const entries = new Map(index.entries.map((entry) => [entry.key, entry]))
  const previous = new Map(index.seen.map((snapshot) => [snapshot.path, new Map(snapshot.entries)]))
  const seen: typeof index.seen = []

  for (const entry of rootMarkdown?.entries ?? []) {
    const old = entries.get(entry.key)
    if (old?.text !== entry.text) {
      entries.set(entry.key, { ...entry, at: root?.mtime ?? 0 })
    }
  }
  for (const legacyPath of legacyPaths) {
    const file = await readRegularFile(legacyPath)
    if (!file) {
      continue
    }
    const relativePath = relative(home, legacyPath)
    const current: [string, string][] = []
    for (const entry of readResultsMarkdown(legacyPath, file.text).entries) {
      const signature = getDiskBaselineSignature(entry.text)
      current.push([entry.key, signature])
      const old = entries.get(entry.key)
      if (
        previous.get(relativePath)?.get(entry.key) !== signature &&
        old?.text !== entry.text &&
        (!old || old.at < file.mtime)
      ) {
        entries.set(entry.key, { ...entry, at: file.mtime })
      }
    }
    seen.push({ path: relativePath, entries: current })
  }
  if (entries.size === 0) {
    return null
  }
  const sorted = [...entries.values()].sort((left, right) => right.at - left.at)
  const content = `${rootMarkdown?.preamble || '# 결과물'}\n\n${sorted.map((entry) => entry.text).join('\n')}\n`
  if (content !== root?.text) {
    if (root) {
      const result = await writeLocalTextFileWithDiskPrecondition(path, content, {
        expectedSignature: getDiskBaselineSignature(root.text),
        requireLosslessUtf8: true
      })
      if (!result.ok) {
        return null
      }
    } else {
      try {
        await writeFile(path, content, { flag: 'wx' })
      } catch (error) {
        if (errnoCodeOrUnknown(error) === 'EEXIST') {
          return null
        }
        throw error
      }
    }
  }
  const state = JSON.stringify({ entries: sorted, seen })
  if (state !== persisted?.text) {
    await writeFileDurable(durableWriteTempPath(indexPath), indexPath, state, 0o600)
  }
  return getDiskBaselineSignature(JSON.stringify(sorted))
}
