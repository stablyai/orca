import type { ChatMoveRequest } from '#shared/rpc-contract/workspace-chat-migration'
import { getPresentStringFlag, getRepeatedStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function invalid(): never {
  throw new RuntimeClientError(
    'invalid_argument',
    'Choose --list, a chat or --worktree with --target-workspace, or --all with an explicit --map source=destination per workspace.'
  )
}
export const moveChats: CommandHandler = async ({ flags, client, json }) => {
  const to = getPresentStringFlag(flags, 'to')
  const target = getPresentStringFlag(flags, 'target-workspace')
  const chat = getPresentStringFlag(flags, 'chat')?.replace(/^(?:chat:)?(?:orca_session_id:)?/, '')
  const workspace = getPresentStringFlag(flags, 'worktree')
  const pairs = getRepeatedStringFlag(flags, 'map')
  const all = flags.has('all')
  if (!to || [chat, workspace, all, flags.has('list')].filter(Boolean).length !== 1) {
    invalid()
  }
  if (flags.has('list')) {
    if (target || pairs.length || flags.has('archive-local')) {
      invalid()
    }
    const plan = await client.call('chats.migration.plan', { to }, { timeoutMs: 60000 })
    printResult(plan, json, (p) =>
      [
        ...p.workspaces.map((w) => `Source ${w.key}  ${w.kind}  ${w.label}`),
        ...p.chats.map(
          (c) => `Chat ${c.id}  ${c.workspace}  ${c.archived ? 'archived' : 'open'}  ${c.title}`
        ),
        ...p.destinations.map((w) => `Destination ${w.key}  ${w.kind}  ${w.label}`)
      ].join('\n')
    )
    return
  }
  let selection: ChatMoveRequest['selection']
  if (all) {
    if (target || !pairs.length) {
      invalid()
    }
    selection = {
      kind: 'all',
      mapping: pairs.map((value) => {
        const parts = value.split('=')
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          invalid()
        }
        return { from: parts[0], to: parts[1] }
      })
    }
  } else {
    if (!target || pairs.length) {
      invalid()
    }
    selection = chat
      ? { kind: 'chat', id: chat, target }
      : { kind: 'workspace', id: workspace ?? invalid(), target }
  }
  const result = await client.call(
    'chats.migrate',
    { to, selection, archiveLocal: flags.has('archive-local') },
    { timeoutMs: 600000 }
  )
  printResult(result, json, (entries) =>
    entries.map((e) => `${e.id} → ${e.receipt?.sessionId ?? e.error}`).join('\n')
  )
  if (result.result.some((entry) => entry.error)) {
    process.exitCode = 1
  }
}
