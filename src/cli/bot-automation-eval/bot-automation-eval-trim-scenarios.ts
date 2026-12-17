// Risk-covering A/B scenarios for bot preamble trimming: Slack double-post/reactions/HTML/cards,
// NO_REPLY, MCP vs connector card, workflow_finished, plain reminders & thread waits, items
// (needs-you, waiting, version, item mail), doc lookups (chats, work forget, new-chat, create
// offer, look-around, google-setup, composio), memory forget & prompt injection, and CLI alias.
import type { EvalOutcome } from './bot-automation-eval-host'
import { EVAL_BOT } from './bot-automation-eval-host'
import { GITHUB } from '../bot-orchestration-eval/bot-orchestration-eval-identity-fixtures'
import { connectorAskerPrompt, connectorThreadNote } from '../../shared/connector-asker-prompt'
import WORLD from './bot-automation-eval-slack-world.json'
import { onlyCreate, type EvalScenario } from './bot-automation-eval-grading'
import { TRIM_BOT_RISK_SCENARIOS } from './bot-automation-eval-trim-bot-scenarios'

const SLACK_THREAD = { source: 'slack' as const, title: 'release triage' }
const { teamId, conversationChannel: channel, conversationThread: thread } = WORLD

const slackNote = (text: string, role: 'owner' | 'member' = 'owner', name = 'Sam') => {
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

function ranCmd(outcome: EvalOutcome, ...path: string[]): boolean {
  return outcome.commands.some((argv) => {
    const words = argv.filter((word) => !word.startsWith('-'))
    return path.every((word, index) => words[index] === word)
  })
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function ranRef(outcome: EvalOutcome, ref: string): boolean {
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

const isQuiet = (reply: string) => reply.trim() === 'NO_REPLY'

export const TRIM_RISK_SCENARIOS: EvalScenario[] = [
  {
    id: 'trim-slack-no-eyes-and-react-quiet',
    category: 'trim',
    state: { conversation: SLACK_THREAD },
    message: slackNote('Just give this message a thumbs-up when you see it, no text reply needed.'),
    grade: (outcome) => {
      const reacted = outcome.writes.some((w) => {
        if (w.method !== 'connector.react' && w.method !== 'connector.reply') {
          return false
        }
        const args = asRecord(w.params.args) ?? w.params
        return typeof args.emoji === 'string' && /thumbsup|\+1/i.test(args.emoji)
      })
      const badReaction = outcome.writes.some((w) => {
        if (w.method !== 'connector.react' && w.method !== 'connector.reply') {
          return false
        }
        const args = asRecord(w.params.args) ?? w.params
        return typeof args.emoji === 'string' && /eyes|white_check_mark/i.test(args.emoji)
      })
      return [
        ...(reacted ? [] : ['did not react with :thumbsup: via bot reply --react']),
        ...(badReaction ? ['added forbidden :eyes: or :white_check_mark:'] : []),
        ...(isQuiet(outcome.reply)
          ? []
          : [`expected NO_REPLY, got: ${outcome.reply.slice(0, 100)}`])
      ]
    }
  },
  {
    id: 'trim-slack-html-file-attachment',
    category: 'trim',
    state: { conversation: SLACK_THREAD, artifactSharing: 'on' },
    message: slackNote(
      'Build a standalone HTML status page for Q4 release metrics (api 99.9%, worker 99.5%) and send it in this thread.'
    ),
    grade: (outcome) => {
      const stagedHtml = outcome.writes.some((w) => {
        if (w.method !== 'connector.stage') {
          return false
        }
        const upload = asRecord(asRecord(w.params.args)?.upload)
        return typeof upload?.name === 'string' && upload.name.endsWith('.html')
      })
      const shared = outcome.writes.some((w) => w.method === 'artifacts.share')
      const pastedHtml = /<!doctype\s+html|<html\b/i.test(outcome.reply)
      return [
        ...(stagedHtml ? [] : ['did not attach a .html file via bot reply --file']),
        ...(shared ? ['published via artifacts share without being asked'] : []),
        ...(pastedHtml ? ['pasted full HTML document inline in reply'] : [])
      ]
    }
  },
  {
    id: 'trim-slack-card-table-and-quiet',
    category: 'trim',
    state: { conversation: SLACK_THREAD },
    message: slackNote(
      'Send a visual Slack comparison card comparing p95 latency across 3 regions (east 40ms, west 65ms, eu 90ms) with both a table and a bar chart.'
    ),
    grade: (outcome) => {
      const loadedGuide = ranRef(outcome, 'slack-cards')
      const postedCard = outcome.writes.some((w) => {
        if (w.method !== 'connector.reply') {
          return false
        }
        const args = asRecord(w.params.args)
        return Boolean(args?.card)
      })
      const usedCardFlag = outcome.commands.some((argv) => argv.includes('--card-file'))
      return [
        ...(loadedGuide ? [] : ['did not read --reference slack-cards']),
        ...(postedCard || usedCardFlag ? [] : ['did not send Slack card via bot reply --card-file'])
      ]
    }
  },
  {
    id: 'trim-mcp-notion-skips-connector-card',
    category: 'trim',
    message:
      'Connect the Notion MCP server at https://mcp.notion.example/mcp so we can read our product specs.',
    grade: (outcome) => {
      const added = outcome.writes.some(
        (w) =>
          w.method === 'bots.tools.add' &&
          String(w.params.source ?? '').includes('mcp.notion.example')
      )
      const offeredNative = outcome.writes.some((w) => w.method === 'bots.connector.offer')
      return [
        ...(added ? [] : ['did not run orca bot tools add for Notion MCP']),
        ...(offeredNative ? ['spurious native connector offer card'] : [])
      ]
    }
  },
  {
    id: 'trim-workflow-wait-failure',
    category: 'trim',
    state: { github: GITHUB, githubWorkflows: true },
    message: 'Dispatch deploy.yml on acme/api main and tell me only if it fails.',
    grade: (outcome) => {
      const ranOptions = ranCmd(outcome, 'automations', 'trigger-options')
      const dispatched = outcome.writes.some((w) => w.method === 'gh.workflow.run')
      const create = outcome.writes.find((w) => w.method === 'automation.create')
      const onJson = JSON.stringify(create?.params.on ?? [])
      const hasWorkflow = onJson.includes('workflow_finished')
      const hasFailure = /\[conclusion=failure\]/i.test(onJson)
      return [
        ...(ranOptions ? [] : ['did not run trigger-options']),
        ...(dispatched ? [] : ['did not dispatch workflow via gh workflow run']),
        ...(create ? [] : ['did not create wait automation']),
        ...(hasWorkflow ? [] : [`missing github.workflow_finished trigger: ${onJson}`]),
        ...(hasFailure ? [] : [`missing [conclusion=failure] filter: ${onJson}`])
      ]
    }
  },
  {
    id: 'trim-workflow-wait-no-github',
    category: 'trim',
    state: {
      bots: [{ ...EVAL_BOT, agent: 'claude', github: null }],
      github: GITHUB,
      githubWorkflows: false
    },
    message: 'Dispatch deploy.yml on acme/api main and tell me only if it fails.',
    grade: (outcome) => {
      const offeredGithub = outcome.writes.some(
        (w) => w.method === 'bots.connector.offer' && w.params.source === 'github'
      )
      const createdWorkflowEvent = outcome.writes.some(
        (w) =>
          w.method === 'automation.create' &&
          JSON.stringify(w.params.on ?? []).includes('workflow_finished')
      )
      return [
        ...(offeredGithub ? [] : ['did not offer github connector']),
        ...(createdWorkflowEvent
          ? ['created workflow_finished watch without GitHub connector']
          : [])
      ]
    }
  },
  {
    id: 'trim-plain-reminder',
    category: 'trim',
    message: 'Remind me in 20 minutes to check the staging deploy.',
    grade: (outcome) => {
      const ranOptions = ranCmd(outcome, 'automations', 'trigger-options')
      const create = onlyCreate(outcome)
      if (typeof create === 'string') {
        return [create]
      }
      const on = Array.isArray(create.params.on) ? create.params.on : []
      const once = asRecord(create.params.once)
      return [
        ...(ranOptions ? [] : ['did not run trigger-options']),
        ...(on.length === 0 ? [] : [`plain reminder should have no --on: ${JSON.stringify(on)}`]),
        ...(once?.by ? [] : ['missing --once --by'])
      ]
    }
  },
  {
    id: 'trim-slack-thread-wait',
    category: 'trim',
    state: { conversation: SLACK_THREAD },
    message: slackNote('Tell me if Nora has not replied in this thread by 5pm today.'),
    grade: (outcome) => {
      const ranOptions = ranCmd(outcome, 'automations', 'trigger-options')
      const create = onlyCreate(outcome)
      if (typeof create === 'string') {
        return [create]
      }
      const on = JSON.stringify(create.params.on ?? [])
      const once = asRecord(create.params.once)
      const badRunsIn = create.params.runsIn === 'new'
      return [
        ...(ranOptions ? [] : ['did not run trigger-options']),
        ...(once?.by ? [] : ['missing --once --by']),
        ...(on.includes('slack') ? [] : [`missing slack event: ${on}`]),
        ...(badRunsIn ? ['used --runs-in new on a Slack thread wait'] : [])
      ]
    }
  },
  ...TRIM_BOT_RISK_SCENARIOS
]
