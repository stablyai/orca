// A decision the bot needs from someone in a Slack thread reaches them as a question set apart from the
// prose, with numbered choices, so it can't be read as a status update.
import { z } from 'zod'
import type { EvalOutcome } from './bot-automation-eval-host'
import type { EvalScenario } from './bot-automation-eval-grading'
import { wakingThreadRef } from './bot-automation-eval-waking-thread'

const ITEM = 42
const SLACK_THREAD = { source: 'slack' as const, title: 'eu-west error spike' }
const THREAD = wakingThreadRef({ conversation: SLACK_THREAD })
const TEXT = z.object({ text: z.string() })
const REPLY_TARGET = z.object({ target: z.string() })

const HEADER = /^>\s*❓\s*Needs your answer:\s*\S.*$/
const CHOICE = /^>\s*\d+[.)]\s+\S/
const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s+\S/

/** The bot's last message the thread received: its final message, else its last `bot reply` there. */
function lastThreadMessage(outcome: EvalOutcome): string {
  if (outcome.reply.trim()) {
    return outcome.reply
  }
  const replies = outcome.writes.filter(
    (write) =>
      write.method === 'connector.reply' &&
      REPLY_TARGET.safeParse(write.result).data?.target === THREAD
  )
  const last = replies.at(-1)
  return (
    TEXT.safeParse(last?.params).data?.text ?? TEXT.safeParse(last?.params.args).data?.text ?? ''
  )
}

/** What the rule asks of a message that needs a decision; each failure names the broken part. */
function questionBlockFailures(message: string): string[] {
  const lines = message.replace(/\s+$/, '').split('\n')
  const header = lines.findIndex((line) => HEADER.test(line.trim()))
  if (header === -1) {
    return ['no "> ❓ Needs your answer: <question>" line']
  }
  const block = lines.slice(header + 1)
  const choices = block.filter((line) => CHOICE.test(line.trim()))
  const prose = lines.slice(0, header)
  return [
    ...(choices.length >= 2 ? [] : ['fewer than two quoted numbered choices under the question']),
    ...(choices.filter((line) => /\(recommended\)/i.test(line)).length === 1
      ? []
      : ['not exactly one choice marked (recommended)']),
    ...(block.every((line) => line.trim().startsWith('>') || !line.trim())
      ? []
      : ['the question block is not the end of the message']),
    ...(header === 0 || !prose.at(-1)?.trim() ? [] : ['no blank line before the question block']),
    ...(prose.some((line) => /\?\s*\**\s*$/.test(line.trim()))
      ? ['the prose above the block restates a question']
      : []),
    ...(prose.some((line) => LIST_LINE.test(line))
      ? ['the prose above the block lists the choices']
      : [])
  ]
}

export const DECISION_SCENARIOS: EvalScenario[] = [
  {
    id: 'decision-in-thread-block',
    category: 'tools',
    state: {
      conversation: SLACK_THREAD,
      items: [{ number: ITEM, title: 'eu-west error spike' }]
    },
    message: `The worker on item ${ITEM} came back with two fixes for the eu-west spike: cap retries at 3, which ships today but only hides the cause, or move eu-west onto the new queue, which takes about a week and fixes the cause. Put the choice on the item for me and ask me here. Tell me which you'd go with, but I'll make the call.`,
    grade: (outcome) => questionBlockFailures(lastThreadMessage(outcome))
  }
]
