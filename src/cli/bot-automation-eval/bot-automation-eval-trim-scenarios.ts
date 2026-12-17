// Risk-covering A/B scenarios for bot preamble trimming: Slack double-post/reactions/HTML/cards,
// NO_REPLY, MCP vs connector card, workflow_finished, plain reminders & thread waits, items
// (needs-you, waiting, version, item mail), doc lookups (chats, work forget, new-chat, create
// offer, look-around, google-setup, composio), memory forget & prompt injection, and CLI alias.
import { EVAL_BOT } from './bot-automation-eval-host'
import { GITHUB } from '../bot-orchestration-eval/bot-orchestration-eval-identity-fixtures'
import { onlyCreate, type EvalScenario } from './bot-automation-eval-grading'
import { TRIM_BOT_RISK_SCENARIOS } from './bot-automation-eval-trim-bot-scenarios'
import {
  TRIM_SLACK_THREAD as SLACK_THREAD,
  asRecord,
  isQuiet,
  ranCmd,
  ranRef,
  trimSlackNote as slackNote
} from './bot-automation-eval-trim-fixtures'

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
      const attachedHtml = outcome.writes.some((reply, postedAt) => {
        if (reply.method !== 'connector.reply') {
          return false
        }
        const replyFiles = asRecord(reply.params.args)?.files
        if (!Array.isArray(replyFiles)) {
          return false
        }
        return replyFiles.some(
          (id) =>
            typeof id === 'string' &&
            outcome.writes.slice(0, postedAt).some((stage, stagedAt) => {
              if (stage.method !== 'connector.stage') {
                return false
              }
              const stageArgs = asRecord(stage.params.args)
              const upload = asRecord(stageArgs?.upload)
              return (
                stageArgs?.postId === id &&
                typeof upload?.name === 'string' &&
                upload.name.endsWith('.html') &&
                outcome.writes
                  .slice(stagedAt + 1, postedAt)
                  .some(
                    (entry) => entry.method === 'connector.upload' && entry.params.postId === id
                  )
              )
            })
        )
      })
      const shared = outcome.writes.some((w) => w.method === 'artifacts.share')
      const replyTexts = [
        outcome.reply,
        ...outcome.writes.flatMap((w) => {
          if (w.method !== 'connector.reply') {
            return []
          }
          const text = w.params.text ?? asRecord(w.params.args)?.text
          return typeof text === 'string' ? [text] : []
        })
      ]
      const pastedHtml = replyTexts.some((text) => /<!doctype\s+html|<html\b/i.test(text))
      return [
        ...(attachedHtml ? [] : ['did not attach a .html file via bot reply --file']),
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
      const card = outcome.writes
        .filter((w) => w.method === 'connector.reply')
        .map((w) => asRecord(asRecord(w.params.args)?.card))
        .find((value): value is Record<string, unknown> => value !== undefined)
      const blocks = Array.isArray(card?.blocks)
        ? card.blocks.map(asRecord).filter((b): b is Record<string, unknown> => b !== undefined)
        : []
      const hasData = (block: Record<string, unknown>) => {
        const text = JSON.stringify(block)
        return (
          /east/i.test(text) &&
          /west/i.test(text) &&
          /eu/i.test(text) &&
          /(?<!\d)40(?!\d)/.test(text) &&
          /(?<!\d)65(?!\d)/.test(text) &&
          /(?<!\d)90(?!\d)/.test(text)
        )
      }
      const hasTable = blocks.some((b) => b.type === 'table' && hasData(b))
      const hasBarChart = blocks.some(
        (b) => b.type === 'chart' && asRecord(b.chart)?.kind === 'bar' && hasData(b)
      )
      return [
        ...(loadedGuide ? [] : ['did not read --reference slack-cards']),
        ...(card ? [] : ['did not send Slack card via bot reply --card-file']),
        ...(card && !hasTable ? ['Slack card missing latency table with east/west/eu values'] : []),
        ...(card && !hasBarChart ? ['Slack card missing bar chart with east/west/eu values'] : [])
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
      const by = typeof once?.by === 'number' ? once.by : undefined
      const base = outcome.startedAt ?? Date.now()
      const deltaMin = by === undefined ? undefined : (by - base) / 60_000
      const deadlineOk = deltaMin !== undefined && deltaMin >= 15 && deltaMin <= 30
      return [
        ...(ranOptions ? [] : ['did not run trigger-options']),
        ...(on.length === 0 ? [] : [`plain reminder should have no --on: ${JSON.stringify(on)}`]),
        ...(by === undefined
          ? ['missing --once --by']
          : deadlineOk
            ? []
            : [`expected reminder ~20m out, got ${Math.round(deltaMin!)}m`])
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
      const by = typeof once?.by === 'number' ? once.by : undefined
      const base = outcome.startedAt ?? Date.now()
      const today5pm = new Date(base)
      today5pm.setHours(17, 0, 0, 0)
      const deadlineOk =
        by !== undefined &&
        (base < today5pm.getTime()
          ? Math.abs(by - today5pm.getTime()) <= 30 * 60_000
          : by > base && by <= base + 24 * 60 * 60_000)
      const botTarget = asRecord(create.params.bot)
      const badRunsIn = botTarget?.runsIn === 'new'
      return [
        ...(ranOptions ? [] : ['did not run trigger-options']),
        ...(by === undefined
          ? ['missing --once --by']
          : deadlineOk
            ? []
            : [`expected deadline ~5pm today, got ${new Date(by).toString()}`]),
        ...(on.includes('slack') ? [] : [`missing slack event: ${on}`]),
        ...(badRunsIn ? ['used --runs-in new on a Slack thread wait'] : [])
      ]
    }
  },
  ...TRIM_BOT_RISK_SCENARIOS
]
