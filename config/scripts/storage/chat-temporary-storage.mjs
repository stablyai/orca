#!/usr/bin/env node
import { resolve } from 'node:path'
import { inspectChatTemporaryStorage } from '../../../src/main/native-chat/conversation-files/native-chat-temporary-storage.ts'

export async function runChatTemporaryStorage(args, output = console.log) {
  if (args.includes('--restore-record')) {
    const record = args[args.indexOf('--restore-record') + 1]
    const destination = args[args.indexOf('--destination') + 1]
    if (
      !record ||
      !args.includes('--destination') ||
      !destination ||
      args.length !== (args.includes('--fetch-published') ? 5 : 4)
    ) {
      throw new Error('Supply --restore-record RECORD --destination NEW_DIRECTORY')
    }
    const { restoreTemporaryCheckoutArchive } =
      await import('../../../src/main/native-chat/conversation-files/native-chat-temporary-checkout-restore.ts')
    await restoreTemporaryCheckoutArchive(
      resolve(record),
      resolve(destination),
      undefined,
      args.includes('--fetch-published')
    )
    output(`Restored temporary checkout to ${resolve(destination)}`)
    return
  }
  if (args.includes('--generated-only') || args.includes('--reclaim-checkouts')) {
    const { runChatTemporaryBudgetMode } = await import('./chat-temporary-budget.mjs')
    return runChatTemporaryBudgetMode(args, output)
  }
  const apply = args.includes('--apply')
  if (apply) {
    throw new Error(
      'Temporary cleanup requires live session and terminal checks. Use Orca Settings → Workspace Cleanup → Storage to review and run cleanup on the owning host.'
    )
  }
  const json = args.includes('--json')
  const value = args.indexOf('--state-directory')
  if (
    value === -1 ||
    !args[value + 1] ||
    args[value + 1].startsWith('--') ||
    args.some(
      (arg, index) =>
        index !== value + 1 && !['--apply', '--json', '--state-directory'].includes(arg)
    )
  ) {
    throw new Error('Usage: pnpm reclaim-chat-temp --state-directory DIRECTORY [--json] [--apply]')
  }
  const directory = resolve(args[value + 1])
  const entries = await inspectChatTemporaryStorage(directory)
  if (!json) {
    output(
      'Temporary chat data on this host. Live session ownership is unavailable to this standalone inspection; use Orca Settings to review expired data.'
    )
    for (const entry of entries) {
      output(`${entry.reason}: ${JSON.stringify(entry.path)}`)
    }
    if (!apply) {
      output(
        'No files removed. Use Orca Settings → Workspace Cleanup → Storage for cleanup with live session checks.'
      )
    }
  }
  if (json) {
    output(JSON.stringify({ stateDirectory: directory, entries }, null, 2))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  runChatTemporaryStorage(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
