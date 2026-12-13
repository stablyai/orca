// A chat's tail as the Bots page's panel shows it: what the owner (or a thread) said, what the agent
// said, and the tools it ran in between, newest last. What the chat itself draws as a notice or keeps
// from the owner stays out: agent mail, Orca's own turns (its first, a restart's resume), a bot's quiet
// marker, reasoning and results.
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isQuietBotResult, stripQuietBotMarker } from '../../../../shared/bot-quiet-result'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'

export type BotViewFeedEntry =
  | { kind: 'user' | 'agent'; key: string; text: string }
  /** A run of tool calls in a row, as one line: each tool once, with how many times. */
  | { kind: 'tools'; key: string; tools: { name: string; count: number }[]; running: boolean }

/** Enough to see where it stands; the chat holds the rest. */
export const BOT_VIEW_FEED_LIMIT = 14

/** Orca's own first turn, setup-card receipts, hand-overs and automation runs read as notices. */
const NOTICE_ORIGINS = new Set(['bot-created', 'card-answer', 'took-over', 'automation-run'])

/** Claude Code's own record of a stopped turn, written as the owner's message. */
const INTERRUPTED_MARKER = /^\[Request interrupted by user[^\]]*\]$/

/** Orca's word to resume after a restart, or the agent's note that a turn was stopped: both sent as
 *  the owner's turn, neither said by the owner. */
function isMachineTurn(text: string): boolean {
  return (
    text === AGENT_SESSION_RESTART_CONTINUATION_MESSAGE ||
    text.startsWith(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE) ||
    INTERRUPTED_MARKER.test(text)
  )
}

/** A Markdown link reads as its words here; the chat draws the link itself. */
const MARKDOWN_LINK = /\[([^\]\n]+)\]\([^)\s]+\)/g

function textOf(blocks: readonly { type: string; text?: string }[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
    .replace(MARKDOWN_LINK, '$1')
    .trim()
}

export function botViewFeed(
  items: readonly AgentJournalRenderItem[],
  limit = BOT_VIEW_FEED_LIMIT
): BotViewFeedEntry[] {
  const entries: BotViewFeedEntry[] = []
  for (const item of items) {
    const { body } = item
    if (body.kind === 'tool-call') {
      const previous = entries.at(-1)
      const running = body.state === 'running'
      if (previous?.kind === 'tools') {
        const tool = previous.tools.find((entry) => entry.name === body.name)
        if (tool) {
          tool.count += 1
        } else {
          previous.tools.push({ name: body.name, count: 1 })
        }
        previous.running ||= running
      } else {
        entries.push({
          kind: 'tools',
          key: item.itemId,
          tools: [{ name: body.name, count: 1 }],
          running
        })
      }
      continue
    }
    if (body.kind !== 'message') {
      continue
    }
    if (body.role === 'user') {
      const notice =
        body.from !== undefined || (body.origin !== undefined && NOTICE_ORIGINS.has(body.origin))
      const text = notice ? '' : textOf(body.blocks)
      if (text && !isMachineTurn(text)) {
        entries.push({ kind: 'user', key: item.itemId, text })
      }
    } else if (body.role === 'assistant') {
      const said = textOf(body.blocks)
      const text = isQuietBotResult(said) ? '' : stripQuietBotMarker(said).trim()
      if (text) {
        entries.push({ kind: 'agent', key: item.itemId, text })
      }
    }
  }
  return entries.slice(-limit)
}
