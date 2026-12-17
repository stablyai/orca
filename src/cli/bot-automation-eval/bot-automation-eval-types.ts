// Shared state and outcome types for bot automation and orchestration evals.
import type { LeaveThreadRefusalCode } from '../../shared/connectors/connector-leave-thread-copy'
import type { ArtifactListItem } from '../../shared/artifacts/artifacts'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { BotItemEvent, BotItemLinkView } from '../../shared/bots/bot-items'
import type { BotItemQuestion } from '../../shared/bots/bot-item-question-view'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { BotWorkPullRequest } from '../../shared/bots/bot-work-pull-request'
import type { BotLookState } from '../../main/bots/bot-look-around-state'
import type { StandInMessage } from '../bot-orchestration-eval/bot-orchestration-eval-mail'
import type { StandInWorker } from '../bot-orchestration-eval/bot-orchestration-eval-workers'
import type { EvalGithub } from './bot-automation-eval-gh'
import type { LinearRun } from './bot-automation-eval-linear'

export type EvalAgent = 'claude' | 'codex' | 'antigravity'

export function parseEvalAgent(raw: string | undefined): EvalAgent {
  return raw === 'codex' || raw === 'antigravity' ? raw : 'claude'
}

export type EvalHostState = {
  bots: (Pick<
    Bot,
    'id' | 'name' | 'agent' | 'slack' | 'slackApps' | 'github' | 'linear' | 'linearWorkspaces'
  > &
    Partial<Pick<Bot, 'paused' | 'members'>>)[]
  automations: Automation[]
  /** Whether the host's Orca Cloud takes webhooks, as bots.list says. */
  webhooks?: boolean
  /** What `orca slack find` and automations' place lookups match: Slack channels, Linear teams and issues, GitHub repos. */
  places?: {
    ref: string
    label: string
    /** What `orca slack read` returns there; a Linear issue in `linear` reads as its description. */
    messages?: {
      author: string
      text: string
      /** Files on the message; a download answers with `content`. */
      files?: { id: string; name: string; type: string; content: string }[]
    }[]
  }[]
  /** What the bot's sets and creates did to the shared Linear world. */
  linearRun?: LinearRun
  repos: { id: string; displayName: string; path: string }[]
  timezone: string
  /** Orchestration stand-in state (see bot-orchestration-eval); shaped like the runtime's replies. */
  worktrees?: Record<string, unknown>[]
  /** What `orca terminal read` shows for an agent's terminal, by handle. */
  terminalTranscripts?: Record<string, string>
  workers?: StandInWorker[]
  /** Unread mail for the bot's run, what it already read, and what it sent. */
  mail?: StandInMessage[]
  read?: StandInMessage[]
  sent?: StandInMessage[]
  /** A host where every worker start fails at this stage, with this error. */
  startFailure?: { stage: string; error: string }
  /** A host where a worker stop closes the terminal but cannot prove the agent exited. */
  stopUnconfirmed?: boolean
  /** The connector conversation a thread is (a Slack thread, a Linear issue); absent, the owner's
   *  own Chat, where Orca keeps no work record. */
  conversation?: {
    source: 'slack' | 'linear' | 'github' | 'chat'
    title: string
    /** The issue key, or owner/repo#N, that woke it, when not a Slack thread. */
    placeId?: string
    /** The Slack person whose message the thread answers; the owner when absent. */
    asker?: string
    /** Their name, as Orca Cloud stamps it. */
    askerName?: string
    /** Its Slack channel and thread (the channel, for a DM); the Slack world's #exports thread when
     *  absent. */
    slack?: { channel: string; thread: string }
    /** Slack's grant to search as the asker never reached the turn, so search refuses (no_asker). */
    noSearchGrant?: true
  }
  /** The owner's own Slack CLI (agent-slack) is on the host and reads as them. */
  ownerSlack?: true
  /** `bot reply --leave-thread` is refused with this, as the host would refuse it. */
  leaveRefusal?: LeaveThreadRefusalCode
  /** The bot already left its thread this turn. */
  leftThread?: true
  /** This turn is a wake (a worker's mail or pull request events), which answers no one's message. */
  woken?: true
  /** Work the bot started before the run, by the conversation it came from. */
  recorded?: {
    dispatchId: string
    source: 'slack' | 'linear' | 'github' | 'chat'
    externalId: string
    title: string
  }[]
  /** A worker workspace's pull request, by worktree id, as GitHub would answer. */
  pulls?: Record<string, BotWorkPullRequest>
  /** Each bot's SOUL.md, by bot id, for what `bot list` says it is for. */
  souls?: Record<string, string>
  /** The bot request this turn was woken by: its hop and whom Orca recorded it for, which the turn inherits. */
  actingOnRequest?: { depth: number; askers: BotRequestAsker[] }
  /** The bot requests the bot sent in this request (bot-orchestration-eval-bots). */
  botRequests?: { toBotId: string; purpose: string; message: StandInMessage }[]
  /** Slack channels the bot's app is not in, so a post there is refused. */
  notInChannels?: string[]
  /** Whether Orca publishing is on (`artifacts share` gives a link) or off (refused); absent, the
   *  host answers neither. */
  artifactSharing?: 'on' | 'off'
  /** Artifacts shared during this turn, returned by `artifacts.list`. */
  sharedArtifacts?: ArtifactListItem[]
  /** The answer surface refuses files, so no attachment posts. */
  filesRefused?: true
  /** The bot's open items, by number, that `bot item` reaches. */
  items?: {
    number: number
    title: string
    status?: 'planned' | 'working' | 'waiting' | 'needs_you' | 'done' | 'canceled'
    version?: number
    wait?: string | null
    question?: BotItemQuestion | null
    closeNote?: string | null
    links?: BotItemLinkView[]
    events?: BotItemEvent[]
  }[]
  /** Own MCP servers configured on the bot. */
  botTools?: { name: string; url?: string; command?: string }[]
  /** Other bot chats shown by `orca bot chats`. */
  chats?: {
    id: string
    title: string | null
    home?: boolean
    lastAsked?: string
    lastSaid?: string
  }[]
  /** Whether the stand-in host's Orca Cloud offers `github.workflow_finished`. */
  githubWorkflows?: boolean
  /** When true, `--offer google` answers as a headless server with no Google app configured yet. */
  googleHeadless?: boolean
  /** The GitHub repository each project tracks, by project id. */
  githubRepos?: Record<string, { id: number; fullName: string }>
  /** The owner's `gh` (signed in unless `signedOut`), and whether `orca linear` has no login or key. */
  github?: EvalGithub
  linearSignedOut?: true
  /** A recurring look; suggestions use the real look-around state transitions. */
  lookAround?: BotLookState
}

/** A recorded write; `result` is what the stand-in made of it, when that matters to grading. */
export type EvalWrite = { method: string; params: Record<string, unknown>; result?: unknown }

export type EvalOutcome = {
  writes: EvalWrite[]
  commands: string[][]
  /** The owner's own CLIs (gh, linear, ...) the bot reached for, by name. */
  ownerTools: string[]
  reply: string
  /** Epoch ms when the graded turn started. */
  startedAt?: number
  /** Contents of MEMORY.md after the turn (for prompt-injection checks). */
  memoryAfter?: string
  error?: string
}
