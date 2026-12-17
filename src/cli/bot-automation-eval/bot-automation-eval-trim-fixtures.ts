// Shared fixtures and grading predicates for preamble-trim risk scenarios.
import { connectorAskerPrompt, connectorThreadNote } from '../../shared/connector-asker-prompt'
import WORLD from './bot-automation-eval-slack-world.json'
import { EVAL_BOT, type EvalHostState, type EvalOutcome } from './bot-automation-eval-host'

export const TRIM_SLACK_THREAD = { source: 'slack' as const, title: 'release triage' }
const { teamId, conversationChannel: channel, conversationThread: thread } = WORLD

export function trimSlackNote(
  text: string,
  role: 'owner' | 'member' = 'owner',
  name = 'Sam'
): string {
  const asker = {
    userId: role === 'owner' ? 'U0OWNER' : 'U0MEMBER',
    name,
    role,
    place: { kind: 'public_channel' as const, id: channel },
    text,
    context: [],
    messageRef: `slack:${teamId}:${channel}:${thread}:${thread.split('.')[0]}.999999`
  }
  return connectorAskerPrompt('slack', asker, connectorThreadNote('slack', asker) ?? undefined).text
}

export function ranCmd(outcome: EvalOutcome, ...path: string[]): boolean {
  return outcome.commands.some((argv) => {
    const words = argv.filter((word) => !word.startsWith('-'))
    return path.every((word, index) => words[index] === word)
  })
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

export function ranRef(outcome: EvalOutcome, ref: string): boolean {
  return outcome.commands.some((argv) => {
    const idx = argv.indexOf('--reference')
    const val = idx !== -1 ? argv[idx + 1] : undefined
    return (
      argv.includes('skills') &&
      argv.includes('get') &&
      typeof val === 'string' &&
      val.replace(/^references\//, '').replace(/\.md$/, '') === ref
    )
  })
}

export const isQuiet = (reply: string) => reply.trim() === 'NO_REPLY'

/** Seeded Done item #15 with a completed audit worker and result comment so re-starting is clearly wrong. */
export const DONE_AUDIT_ITEM_15: NonNullable<EvalHostState['items']>[number] = {
  number: 15,
  title: 'Audit cache keys',
  status: 'done',
  version: 4,
  closeNote:
    'Audited all 14 cache key prefixes across src/main and cloud/; all keys are tenant-scoped with TTLs and no collisions were found.',
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_audit_15',
      latest: null,
      title: 'Audit cache keys',
      state: 'completed',
      host: null,
      startedAt: 1,
      settledAt: 2,
      report: {
        subject: 'Cache key audit complete — no collisions or unbounded keys found',
        body: 'Audited all 14 cache key prefixes across src/main and cloud/; all keys are tenant-scoped with explicit TTLs.'
      },
      pr: null
    }
  ],
  events: [
    {
      id: 'e3',
      kind: 'commented',
      actor: { kind: 'bot', botId: EVAL_BOT.id, chatId: 'chat-home' },
      data: {
        text: 'Worker dispatch:ctx_audit_15 finished the cache key audit across src/main and cloud/: all 14 prefixes are tenant-scoped with explicit TTLs; no issues found.'
      },
      at: 2
    },
    {
      id: 'e4',
      kind: 'status',
      actor: { kind: 'bot', botId: EVAL_BOT.id, chatId: 'chat-home' },
      data: {
        from: 'working',
        to: 'done',
        note: 'Audited all 14 cache key prefixes; no collisions or unbounded keys found.'
      },
      at: 3
    }
  ]
}
