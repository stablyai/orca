import { resolve } from 'node:path'
import { reclaimChatTemporaryBudget } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-budget.ts'
import { createTemporaryGeneratedOutputGate } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-process-paths.ts'
import { CHAT_FOLDER_NAME } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-folder.ts'
import { proveIgnoredUntrackedGeneratedDirectory } from '../worktree-storage/reclaim-worktree-generated-files.mjs'

export async function runChatTemporaryBudgetMode(args, output = console.log) {
  const flags = new Set([
    '--generated-only',
    '--apply',
    '--json',
    '--reclaim-checkouts',
    '--checkouts-only',
    '--archives-only'
  ])
  const values = new Set([
    '--state-directory',
    '--chat-key',
    '--budget-gib',
    '--minimum-free-gib',
    '--min-age-hours',
    '--passes',
    '--max-run-seconds',
    '--archive-budget-gib',
    '--archive-retention-days',
    '--published-repository'
  ])
  const parsed = new Map()
  for (let index = 0; index < args.length; index++) {
    const name = args[index]
    if (flags.has(name)) {
      continue
    }
    if (!values.has(name) || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error(`Invalid temporary budget option: ${name}`)
    }
    if (parsed.has(name)) {
      throw new Error(`Repeated temporary budget option: ${name}`)
    }
    parsed.set(name, args[++index])
  }
  const directory = parsed.get('--state-directory')
  const key = parsed.get('--chat-key')
  if (!directory || (key && !CHAT_FOLDER_NAME.test(key))) {
    throw new Error('Supply --state-directory DIRECTORY and an optional 32-character --chat-key')
  }
  const number = (name, multiplier) =>
    parsed.has(name) ? Number(parsed.get(name)) * multiplier : undefined
  let incomplete = false
  const failures = []
  const maxPasses = Number(parsed.get('--passes') ?? 1)
  if (!Number.isInteger(maxPasses) || maxPasses < 1 || maxPasses > 32) {
    throw new Error('--passes must be an integer from 1 to 32')
  }
  const controller = new AbortController()
  const abort = () => controller.abort(new Error('Temporary cleanup interrupted'))
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  const options = {
    signal: controller.signal,
    publishedRepositories: parsed.has('--published-repository')
      ? [resolve(parsed.get('--published-repository'))]
      : undefined,
    archivesOnly: args.includes('--archives-only'),
    archiveBudgetBytes: number('--archive-budget-gib', 1024 ** 3),
    archiveRetentionMs: number('--archive-retention-days', 24 * 60 * 60_000),
    cursor: { checkouts: new Map() },
    skipGeneratedReclaim: args.includes('--checkouts-only'),
    maxRunMs: number('--max-run-seconds', 1000),
    reclaimCheckouts: args.includes('--reclaim-checkouts'),
    canRemoveCheckout: createTemporaryGeneratedOutputGate({ cacheMs: 0 }),
    onArchiveCompacted: (source, record) =>
      process.stderr.write(
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'archive-compacted',
          source,
          record
        })}\n`
      ),
    onCheckoutArchiveStarted: (path) =>
      process.stderr.write(
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'checkout-archive-start',
          path
        })}\n`
      ),
    onCheckoutReclaimed: (path, record) =>
      process.stderr.write(
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'checkout-removed',
          path,
          record
        })}\n`
      ),
    onCheckoutHeld: (path, error) =>
      process.stderr.write(
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'checkout-kept',
          path,
          reason: String(error)
        })}\n`
      ),
    apply: args.includes('--apply'),
    sessionKeys: key ? new Set([key]) : undefined,
    maxChatBytes: number('--budget-gib', 1024 ** 3),
    minimumFreeBytes: number('--minimum-free-gib', 1024 ** 3),
    generatedIdleMs: number('--min-age-hours', 60 * 60_000),
    canRemoveSession: () => false,
    canRemoveGeneratedOutput: createTemporaryGeneratedOutputGate(),
    isGeneratedOutput: proveIgnoredUntrackedGeneratedDirectory,
    onFailure: (path, error) => {
      failures.push({ path, error: String(error) })
      process.stderr.write(
        `${JSON.stringify({ at: new Date().toISOString(), event: 'preservation-kept', path, reason: String(error) })}\n`
      )
    },
    onIncomplete: () => {
      incomplete = true
    }
  }
  const runs = []
  try {
    for (let pass = 0; pass < maxPasses; pass++) {
      const run = await reclaimChatTemporaryBudget(resolve(directory), options)
      runs.push(run)
      if (controller.signal.aborted) {
        break
      }
      if (
        !run.archiveMaintenance.pending &&
        run.removed === 0 &&
        run.checkoutsRemoved === 0 &&
        [...options.cursor.checkouts.values(), ...(options.cursor.clones?.values() ?? [])].every(
          (cursor) => cursor.pending.length === 0 && cursor.ready.length === 0
        )
      ) {
        break
      }
    }
  } finally {
    process.removeListener('SIGINT', abort)
    process.removeListener('SIGTERM', abort)
  }
  const result = {
    removed: runs.reduce((sum, run) => sum + run.removed, 0),
    checkoutsRemoved: runs.reduce((sum, run) => sum + run.checkoutsRemoved, 0),
    failed: runs.reduce((sum, run) => sum + run.failed, 0),
    chats: runs.flatMap((run) => run.chats),
    freeBytesBefore: runs[0].freeBytesBefore,
    freeBytesAfter: runs.at(-1).freeBytesAfter,
    archiveMaintenance: runs.map((run) => run.archiveMaintenance),
    passes: runs.length
  }
  if (args.includes('--json')) {
    output(
      JSON.stringify(
        {
          stateDirectory: resolve(directory),
          generatedOnly: !options.reclaimCheckouts,
          incomplete: incomplete || failures.length > 0,
          failures,
          ...result
        },
        null,
        2
      )
    )
  } else {
    output(
      options.reclaimCheckouts
        ? 'Checkout cleanup preserves files and Git data in a verified recovery archive with a 30-day, 10 GiB profile limit.'
        : 'Generated-only budget cleanup preserves source files, Git history and alternates providers.'
    )
    for (const chat of result.chats) {
      output(
        `${chat.key}: ${chat.measuredBytes} measured bytes${chat.partial ? ' (partial)' : ''}; ${chat.candidates} generated directories ${args.includes('--apply') ? 'removed' : 'eligible'}`
      )
    }
    output(
      `Removed: ${result.removed}; failed: ${result.failed}; volume free bytes: ${result.freeBytesBefore} -> ${result.freeBytesAfter}`
    )
    if (!args.includes('--apply')) {
      output('Preview only. Add --apply to reclaim eligible generated directories.')
    }
  }
  if (result.failed || failures.length) {
    process.exitCode = 1
  }
  return result
}
