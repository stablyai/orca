import { constants, type Dirent } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'

const names = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'SKILL.md',
  'copilot-instructions.md'
])
const limits = {
  entries: 20000,
  depth: 12,
  files: 100,
  fileBytes: 128 * 1024,
  totalBytes: 1024 * 1024
}
const label = 'Text overlap candidates for review'

type Source = { path: string; bytes: Buffer; grams: Set<string> }

function trigrams(text: string): Set<string> {
  const chars = Array.from(text.replaceAll(' ', ''))
  // Compare shorter, nonblank instructions as a single token instead of two empty sets.
  if (chars.length < 3) {
    return new Set([chars.join('')])
  }
  const grams = new Set<string>()
  for (let i = 2; i < chars.length; i++) {
    grams.add(chars[i - 2] + chars[i - 1] + chars[i])
  }
  return grams
}

function compare(sources: Source[], threshold: number) {
  const pairs = []
  for (const [index, left] of sources.entries()) {
    for (let j = index + 1; j < sources.length; j++) {
      const right = sources[j]
      const [small, large] =
        left.grams.size <= right.grams.size ? [left.grams, right.grams] : [right.grams, left.grams]
      // The size ratio bounds Jaccard even when every smaller-set trigram matches.
      if (small.size / large.size < threshold) {
        continue
      }
      let common = 0
      for (const gram of small) {
        if (large.has(gram)) {
          common++
        }
      }
      const union = small.size + large.size - common
      const score = common / union
      if (score >= threshold) {
        pairs.push({
          left: left.path,
          right: right.path,
          score,
          identicalBytes: left.bytes.equals(right.bytes)
        })
      }
    }
  }
  return pairs
}

async function readSource(path: string, remaining: number) {
  const stats = await lstat(path)
  if (!stats.isFile() || stats.nlink !== 1 || relative(path, await realpath(path))) {
    return 'unsafe'
  }
  if (stats.size > limits.fileBytes) {
    return 'fileBytes'
  }
  if (stats.size > remaining) {
    return 'totalBytes'
  }
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const current = await handle.stat()
    if (
      current.dev !== stats.dev ||
      current.ino !== stats.ino ||
      relative(path, await realpath(path))
    ) {
      return 'unsafe'
    }
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      Math.min(remaining, limits.fileBytes),
      { regularFileOnly: true }
    )
    return buffer
  } finally {
    await handle.close()
  }
}

async function scan(root: string, threshold: number) {
  const sources: Source[] = []
  const skipped = {
    blank: 0,
    unsafe: 0,
    unreadable: 0,
    excluded: 0,
    fileBytes: 0,
    totalBytes: 0,
    depth: 0
  }
  let entries = 0
  let files = 0
  let bytes = 0
  let stopped: 'entries' | 'files' | null = null

  async function visit(folder: string, prefix: string, depth: number): Promise<void> {
    if (!(await lstat(folder)).isDirectory() || relative(folder, await realpath(folder))) {
      if (depth === 0) {
        throw new Error('Invalid root')
      }
      skipped.unsafe++
      return
    }
    const children: Dirent[] = []
    for await (const entry of await opendir(folder)) {
      // Never select an arbitrary subset of a directory in filesystem enumeration order.
      if (entries === limits.entries) {
        stopped = 'entries'
        return
      }
      entries++
      children.push(entry)
    }
    children.sort(
      (a, b) =>
        Number(a.isDirectory()) - Number(b.isDirectory()) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    )
    for (const child of children) {
      if (stopped) {
        return
      }
      const path = join(folder, child.name)
      const name = `${prefix}${child.name}`
      try {
        if (child.isSymbolicLink()) {
          skipped.unsafe++
        } else if (child.isDirectory()) {
          if (child.name === '.git' || child.name === 'node_modules') {
            skipped.excluded++
          } else if (depth === limits.depth) {
            skipped.depth++
          } else {
            await visit(path, `${name}/`, depth + 1)
          }
        } else if (
          names.has(child.name) ||
          (name.startsWith('.cursor/rules/') && name.endsWith('.mdc'))
        ) {
          if (files === limits.files) {
            stopped = 'files'
            return
          }
          files++
          const data = await readSource(path, limits.totalBytes - bytes)
          if (typeof data === 'string') {
            skipped[data]++
            continue
          }
          bytes += data.length
          const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
          if (!text.trim()) {
            skipped.blank++
          } else {
            sources.push({ path: name, bytes: data, grams: trigrams(text) })
          }
        }
      } catch {
        skipped.unreadable++
      }
    }
  }

  await visit(root, '', 0)
  return {
    label,
    threshold,
    limits,
    entries,
    files,
    bytes,
    compared: sources.length,
    skipped,
    stopped,
    truncated: Boolean(stopped || skipped.depth || skipped.fileBytes || skipped.totalBytes),
    pairs: compare(sources, threshold)
  }
}

function format(report: Awaited<ReturnType<typeof scan>>): string {
  const { limits, skipped, pairs } = report
  return [
    `${report.label} (threshold ${report.threshold})`,
    ...pairs.map(({ left, right, score, identicalBytes }) =>
      [
        score,
        identicalBytes ? 'same bytes' : 'different bytes',
        escapeTerminalControlCharacters(left, true),
        escapeTerminalControlCharacters(right, true)
      ].join('\t')
    ),
    `Compared ${report.compared} files. Visited ${report.entries}/${limits.entries} entries, checked ${report.files}/${limits.files} files and read ${report.bytes}/${limits.totalBytes} bytes.`,
    `Maximum depth ${limits.depth}, ${limits.fileBytes} bytes per file. Truncated: ${report.truncated}. Stopped at: ${report.stopped ?? 'none'}.`,
    `Skipped: ${Object.entries(skipped)
      .map(([key, count]) => `${key}=${count}`)
      .join(', ')}`
  ].join('\n')
}

const run: CommandHandler = async ({ flags, client, cwd, json }) => {
  const threshold = Number(getPresentNonBlankStringFlag(flags, 'threshold') ?? '0.62')
  if (!(threshold > 0 && threshold <= 1)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--threshold must be greater than 0 and at most 1.'
    )
  }
  const localOnly = new RuntimeClientError(
    'unavailable',
    'Instruction overlap requires one local workspace on this computer.'
  )
  if (client.isRemote || getCallerExecutionHostId() !== LOCAL_EXECUTION_HOST_ID) {
    throw localOnly
  }
  const shown = await client.call('worktree.show', {
    worktree: await getRequiredWorktreeSelector(flags, 'worktree', cwd, client),
    matchFolderWorkspaces: true
  })
  const row = shown.result.worktree
  const path = row.taskFolderRoot ?? row.path
  if (
    (row.identity?.executionHostId ?? row.hostId) !== LOCAL_EXECUTION_HOST_ID ||
    (row.hostId && row.hostId !== LOCAL_EXECUTION_HOST_ID) ||
    row.runtimeOwnerEnvironmentId ||
    !isAbsolute(path) ||
    /^[\\/]{2}/.test(path)
  ) {
    throw localOnly
  }

  const root = resolve(path)
  const home = await realpath(homedir()).catch(() => {
    throw localOnly
  })
  if (
    isPathInsideOrEqual(root, home) ||
    ['.codex', '.claude', '.gemini', '.cursor', '.config', '.copilot', '.agents'].some((dir) =>
      isPathInsideOrEqual(join(home, dir), root)
    )
  ) {
    throw localOnly
  }
  const report = await scan(root, threshold).catch(() => {
    throw new RuntimeClientError('unavailable', 'The local workspace root is unreadable or linked.')
  })
  printResult({ ...shown, result: report }, json, format)
}

export const WORKTREE_INSTRUCTION_HANDLERS: Record<string, CommandHandler> = {
  'worktree instructions': run
}
