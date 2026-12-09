import { resolve } from 'node:path'
import { reclaimChatTemporaryBudget } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-budget.ts'
import { createTemporaryGeneratedOutputGate } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-process-paths.ts'
import { CHAT_FOLDER_NAME } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-folder.ts'
import { proveIgnoredUntrackedGeneratedDirectory } from '../worktree-storage/reclaim-worktree-generated-files.mjs'

export async function runChatTemporaryBudgetMode(args, output = console.log) {
  const flags = new Set(['--generated-only', '--apply', '--json'])
  const values = new Set([
    '--state-directory',
    '--chat-key',
    '--budget-gib',
    '--minimum-free-gib',
    '--min-age-hours',
    '--passes'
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
  const options = {
    cursor: { checkouts: new Map() },
    apply: args.includes('--apply'),
    sessionKeys: key ? new Set([key]) : undefined,
    maxChatBytes: number('--budget-gib', 1024 ** 3),
    minimumFreeBytes: number('--minimum-free-gib', 1024 ** 3),
    generatedIdleMs: number('--min-age-hours', 60 * 60_000),
    canRemoveSession: () => false,
    canRemoveGeneratedOutput: createTemporaryGeneratedOutputGate(),
    isGeneratedOutput: proveIgnoredUntrackedGeneratedDirectory,
    onFailure: (path, error) => failures.push({ path, error: String(error) }),
    onIncomplete: () => {
      incomplete = true
    }
  }
  const runs = []
  for (let pass = 0; pass < maxPasses; pass++) {
    const run = await reclaimChatTemporaryBudget(resolve(directory), options)
    runs.push(run)
    if (
      run.removed === 0 &&
      [...options.cursor.checkouts.values()].every(
        (cursor) => cursor.pending.length === 0 && cursor.ready.length === 0
      )
    ) {
      break
    }
  }
  const result = {
    removed: runs.reduce((sum, run) => sum + run.removed, 0),
    failed: runs.reduce((sum, run) => sum + run.failed, 0),
    chats: runs.flatMap((run) => run.chats),
    freeBytesBefore: runs[0].freeBytesBefore,
    freeBytesAfter: runs.at(-1).freeBytesAfter,
    passes: runs.length
  }
  if (args.includes('--json')) {
    output(
      JSON.stringify(
        {
          stateDirectory: resolve(directory),
          generatedOnly: true,
          incomplete,
          failures,
          ...result
        },
        null,
        2
      )
    )
  } else {
    output(
      'Generated-only budget cleanup preserves source files, Git history and alternates providers.'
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
  if (result.failed) {
    process.exitCode = 1
  }
  return result
}
