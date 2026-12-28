import {
  EVENT_ONLY_SCHEDULE,
  hostAnswersThreads,
  isConnectorTrigger,
  THREAD_REPLIES_UNSUPPORTED,
  type AutomationEventTrigger
} from '../../shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotResultsTo,
  AutomationBotRunsIn,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import {
  botAutomationSetup,
  chatRunAgentSetupRefusal
} from '../../shared/bots/settings/bot-agent-setup'
import { botEventTriggerRefusal } from '../../shared/bot-event-sources'
import { botResultsOf, type BotResultsTarget } from '#shared/automations/bot-automation-target-edit'
import type { HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getPromptFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { findBot } from '../bots/bot'
import { applyBotAgentSetupEdit, type BotAgentSetupEdit } from '../bots/bot-agent-setup-edit'
import { getEnabledFlag } from './automation-handler-flags'
import { getPrecheckFlag } from './automation-precheck-flag'
import { getTimezoneFlags } from './automation-timezone-flag'
import { legacyPlaceOf } from '../../shared/connector-place-names'
import { assertAutomationFieldsSupported } from './automation-host-support'
import { callerChat } from './automation-caller-chat'
import { automationItemFlag, linkAutomationToItem } from './automation-item-link'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import type { AutomationOnce } from '../../shared/automation-once'

// A bot brings its own folder and session, so these flags have nothing to set.
const NOT_WITH_BOT_FLAGS = [
  'repo',
  'workspace',
  'project',
  'host',
  'project-host-setup',
  'source-context',
  'workspace-mode',
  'base-branch',
  'reuse-session',
  'fresh-session',
  'setup'
]

const NOT_WITH_BOT_REFUSALS: Record<string, string> = {
  provider:
    '--provider cannot be used with --bot; use --agent <agent> (with --model/--effort) to run this automation on another agent.',
  'extra-agent-args':
    "A bot's runs are chats and take no agent arguments; use --model and --effort."
}

/** Read like worker-start's --agent, --model and --effort; undefined when none is given. */
export function getBotAgentSetupEdit(
  flags: Map<string, string | boolean>
): BotAgentSetupEdit | undefined {
  // An empty --agent must fail: a dropped override silently runs the automation on the bot's own agent.
  const agent = getPresentStringFlag(flags, 'agent')
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  if (agent === undefined && model === undefined && effort === undefined) {
    return undefined
  }
  if (agent === 'bot') {
    if (model !== undefined || effort !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        "--agent bot uses the bot's own model; drop --model and --effort."
      )
    }
    return { kind: 'clear' }
  }
  if (agent !== undefined && !isBotAgent(agent)) {
    const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === agent)
    throw new RuntimeClientError(
      'invalid_argument',
      `Bots can't run on ${agent}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
    )
  }
  return { kind: 'set', ...(agent ? { agent } : {}), model, effort }
}

/** The target with an agent edit applied; one that continues a chat keeps that chat's agent. */
function withAgentSetup(
  target: AutomationBotTarget,
  edit: BotAgentSetupEdit | undefined,
  bot: Pick<Bot, 'agent' | 'launch'> | undefined
): AutomationBotTarget {
  const next = { ...target }
  if (edit) {
    const base = target.agentSetup ?? (bot ? { agent: bot.agent, launch: bot.launch } : null)
    if (!base) {
      throw new RuntimeClientError('invalid_argument', 'The bot this automation runs as is gone.')
    }
    const setup = applyBotAgentSetupEdit(base, edit)
    if (setup) {
      next.agentSetup = setup
    } else {
      delete next.agentSetup
    }
  }
  if (next.agentSetup && next.runsIn !== 'new') {
    throw new RuntimeClientError('invalid_argument', chatRunAgentSetupRefusal())
  }
  return next
}

type RunsInChoice = Pick<AutomationBotTarget, 'runsIn' | 'chat'>

/** new, chat (the Home Chat), or chat:<id> for one of the bot's chats as `orca bot chats` prints it. */
function parseRunsIn(raw: string | undefined, fallback: AutomationBotRunsIn): RunsInChoice {
  if (raw === undefined || raw === 'new' || raw === 'chat') {
    return { runsIn: raw ?? fallback }
  }
  const id = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length).trim() : ''
  if (id) {
    return { runsIn: 'chat', chat: { sessionId: id } }
  }
  throw new RuntimeClientError('invalid_argument', '--runs-in must be new, chat or chat:<id>')
}

const NEW_CHAT_RESULTS = 'new-chat'

/** new-chat lists each run's own chat under the bot; every other place clears that. */
function parseResults(raw: string | undefined): BotResultsTarget | undefined {
  if (raw === NEW_CHAT_RESULTS) {
    return botResultsOf(NEW_CHAT_RESULTS)
  }
  const resultsTo = parseResultsTo(raw)
  return resultsTo && { resultsTo, showRunChat: undefined }
}

function assertRunChatIsNew(results: BotResultsTarget | undefined, runsIn: AutomationBotRunsIn) {
  if (results?.showRunChat && runsIn !== 'new') {
    throw new RuntimeClientError('invalid_argument', '--results-to new-chat needs --runs-in new')
  }
}

function parseResultsTo(raw: string | undefined): AutomationBotResultsTo | undefined {
  if (
    raw === undefined ||
    raw === 'chat' ||
    raw === 'none' ||
    raw === 'thread' ||
    raw === 'owner'
  ) {
    return raw
  }
  const [kind, ...rest] = raw.split(':')
  const place = rest.join(':').trim()
  // An id or key in its one spelling; the host looks a #name, link or ref up.
  if (place && kind === 'channel') {
    return { channel: legacyPlaceOf('slack', place) ?? place }
  }
  if (place && kind === 'linear') {
    return { linearIssue: place }
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--results-to must be chat, new-chat, thread, owner, none, channel:<channel> or linear:<issue>'
  )
}

// A run started only by a connected app's events answers in that event's thread unless told
// otherwise, where the host can bind the thread.
function defaultResultsTo(
  runsIn: AutomationBotRunsIn,
  on: readonly AutomationEventTrigger[] | undefined,
  schedule: { dtstart: number },
  threadReplies: boolean | undefined
): AutomationBotResultsTo {
  const eventsOnly = schedule.dtstart === EVENT_ONLY_SCHEDULE.dtstart && Boolean(on?.length)
  const answersThreads = threadReplies || hostAnswersThreads(on)
  return answersThreads && eventsOnly && runsIn === 'new' && (on ?? []).every(isConnectorTrigger)
    ? 'thread'
    : 'chat'
}

/** The bot target named by --bot, or null when the automation targets a project. A wait answers
 *  the person who asked, so it runs in the bot's Chat and reports there unless told otherwise; the
 *  host moves one made from another of the bot's chats, wait or recurring, to that chat. */
export async function getBotTargetFlags(
  flags: Map<string, string | boolean>,
  client: HandlerContext['client'],
  on: readonly AutomationEventTrigger[] | undefined,
  schedule: { dtstart: number },
  once?: AutomationOnce
): Promise<{ bot: Bot; target: AutomationBotTarget } | null> {
  const selector = getPresentStringFlag(flags, 'bot')
  const agentEdit = getBotAgentSetupEdit(flags)
  if (!selector) {
    // Only a bot's automations start on events.
    if (flags.has('runs-in') || flags.has('results-to') || flags.has('on') || once) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--runs-in, --results-to, --on and --once need --bot'
      )
    }
    if (agentEdit) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--agent, --model and --effort need --bot; a project automation takes --provider.'
      )
    }
    return null
  }
  // Either starts runs, so both would run on a schedule nobody asked for beside the events.
  if (on?.length && (flags.has('trigger') || flags.has('schedule'))) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--on starts a run on each event, so drop --trigger; for a schedule as well, create a second automation with --trigger.'
    )
  }
  const refused = Object.keys(NOT_WITH_BOT_REFUSALS).find((flag) => flags.has(flag))
  if (refused) {
    throw new RuntimeClientError('invalid_argument', NOT_WITH_BOT_REFUSALS[refused])
  }
  const conflict = NOT_WITH_BOT_FLAGS.find((flag) => flags.has(flag))
  if (conflict) {
    throw new RuntimeClientError('invalid_argument', `--${conflict} cannot be used with --bot`)
  }
  const runsInChoice = parseRunsIn(
    getOptionalStringFlagAllowingEmpty(flags, 'runs-in'),
    once ? 'chat' : 'new'
  )
  const { runsIn } = runsInChoice
  const asked = parseResults(getOptionalStringFlagAllowingEmpty(flags, 'results-to'))
  assertRunChatIsNew(asked, runsIn)
  // Listing first also refuses a host without bots, which would drop the bot and target cwd.
  const bot = await findBot(client, selector)
  if (asked?.resultsTo === 'thread' && !bot.threadReplies && !hostAnswersThreads(on)) {
    throw new RuntimeClientError('invalid_argument', THREAD_REPLIES_UNSUPPORTED)
  }
  const results = asked ?? {
    resultsTo: once ? 'chat' : defaultResultsTo(runsIn, on, schedule, bot.threadReplies)
  }
  return {
    bot,
    target: withAgentSetup({ botId: bot.id, ...runsInChoice, ...results }, agentEdit, bot)
  }
}

type BotTargetEdits = Partial<
  Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo' | 'showRunChat'>
>

/** What an edit's --runs-in and --results-to change; parsed before any host call, so a bad one fails first. */
export function getBotTargetEditFlags(flags: Map<string, string | boolean>): BotTargetEdits {
  return {
    // A new --runs-in replaces the saved chat, so one without chat:<id> clears it.
    ...(flags.has('runs-in')
      ? { chat: undefined, ...parseRunsIn(getRequiredStringFlag(flags, 'runs-in'), 'new') }
      : {}),
    ...(flags.has('results-to')
      ? (parseResults(getRequiredStringFlag(flags, 'results-to')) ?? { resultsTo: 'chat' })
      : {})
  }
}

/** Whether an edit needs the live bot: a new setup with none saved starts from what the bot runs. */
export function editNeedsBot(
  automation: Pick<Automation, 'bot'>,
  agentEdit: BotAgentSetupEdit | undefined
): boolean {
  return agentEdit?.kind === 'set' && automation.bot !== undefined && !automation.bot.agentSetup
}

/** The saved bot target with an edit's changes; undefined when the edit changes none of them. */
export function editedBotTarget(
  automation: Pick<Automation, 'bot'>,
  edits: BotTargetEdits,
  agentEdit?: BotAgentSetupEdit,
  bot?: Pick<Bot, 'agent' | 'launch'>
): AutomationBotTarget | undefined {
  if (edits.runsIn === undefined && edits.resultsTo === undefined && !agentEdit) {
    return undefined
  }
  if (!automation.bot) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--runs-in, --results-to, --agent, --model and --effort apply only to a bot's automation"
    )
  }
  const next = { ...automation.bot, ...edits }
  assertRunChatIsNew(edits.showRunChat ? next : undefined, next.runsIn)
  return withAgentSetup(next, agentEdit, bot)
}

/** A bot automation names only the bot; the host fills in its folder and agent. */
export async function createBotAutomation(
  client: HandlerContext['client'],
  flags: Map<string, string | boolean>,
  { bot, target }: { bot: Bot; target: AutomationBotTarget },
  schedule: { rrule: string; dtstart: number },
  on: AutomationEventTrigger[] | undefined,
  once?: AutomationOnce
) {
  // Checked here too, since an older host saves the rule and it never fires.
  const refusal = botEventTriggerRefusal(bot, on ?? [])
  if (refusal) {
    throw new RuntimeClientError('invalid_argument', refusal)
  }
  await assertAutomationFieldsSupported(client, { showRunChat: target.showRunChat })
  const item = await automationItemFlag(client, flags, bot.id)
  const runsInDefault = !flags.has('runs-in') || (once && target.runsIn === 'chat' && !target.chat)
  const saved = await client.call<{ automation: Automation }>('automation.create', {
    name: getRequiredStringFlag(flags, 'name'),
    prompt: getPromptFlag(flags),
    precheck: getPrecheckFlag(flags),
    agentId: botAutomationSetup(target, bot).agent,
    bot: target,
    workspaceMode: 'existing',
    ...getTimezoneFlags(flags),
    enabled: getEnabledFlag(flags),
    missedRunGraceMinutes: getOptionalNonNegativeIntegerFlag(flags, 'missed-run-grace-minutes'),
    ...schedule,
    ...(on?.length ? { on } : {}),
    ...(once ? { once } : {}),
    ...callerChat(),
    ...(runsInDefault ? { runsInDefault: true } : {})
  })
  if (item !== undefined) {
    await linkAutomationToItem(client, item, saved.result.automation.id)
  }
  return saved
}
