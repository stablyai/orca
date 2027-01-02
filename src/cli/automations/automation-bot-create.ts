import {
  EVENT_ONLY_SCHEDULE,
  hasAutomationSchedule,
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
import type { Bot } from '../../shared/bot-types'
import {
  botAutomationSetup,
  chatRunAgentSetupRefusal
} from '../../shared/bots/settings/bot-agent-setup'
import { botEventTriggerRefusal } from '../../shared/bot-event-sources'
import type { HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getPromptFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveBotAgentId } from '../bots/bot-agent-id'
import { findBot } from '../bots/bot-client'
import { applyBotAgentSetupEdit, type BotAgentSetupEdit } from '../bots/bot-agent-setup-edit'
import { getEnabledFlag } from './automation-handler-flags'
import { getPrecheckFlag } from './automation-precheck-flag'
import { getTimezoneFlags } from './automation-timezone-flag'
import { legacyPlaceOf } from '../../shared/connector-place-names'
import { callerChat } from './automation-caller-chat'
import { automationItemFlag, linkAutomationToItem } from './automation-item-link'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import type { AutomationOnce } from '../../shared/automation-once'
import { takesBotResultNote } from '#shared/automation-bot-target'
import { AUTOMATION_SKIP_NOTE_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import { readAutomationHostCapabilities } from './automation-host-support'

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
  // Blank --agent/--model/--effort must fail instead of falling back to the bot's default.
  const agent = getPresentNonBlankStringFlag(flags, 'agent')
  const model = getPresentNonBlankStringFlag(flags, 'model')
  const effort = getPresentNonBlankStringFlag(flags, 'effort')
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
  return { kind: 'set', ...(agent ? { agent } : {}), model, effort }
}

/** The edit with a custom ACP agent's name as its ID. */
export async function resolveBotAgentSetupEdit(
  client: HandlerContext['client'],
  flags: Map<string, string | boolean>
): Promise<BotAgentSetupEdit | undefined> {
  const edit = getBotAgentSetupEdit(flags)
  return edit?.kind === 'set' && edit.agent
    ? { ...edit, agent: await resolveBotAgentId(client, edit.agent) }
    : edit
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

function noteFlag(
  flags: Map<string, string | boolean>
): Pick<AutomationBotTarget, 'skipNoteOnNoReply'> {
  const value = getPresentStringFlag(flags, 'skip-note-on-no-reply')
  if (value === undefined) {
    return {}
  }
  if (value !== 'on' && value !== 'off') {
    throw new RuntimeClientError('invalid_argument', '--skip-note-on-no-reply must be on or off')
  }
  return { skipNoteOnNoReply: value === 'on' }
}

export async function assertNoteFlagSupported(
  client: HandlerContext['client'],
  target: AutomationBotTarget,
  schedule: Pick<Automation, 'dtstart'>
): Promise<void> {
  if (!target.skipNoteOnNoReply) {
    return
  }
  if (!takesBotResultNote(target) || !hasAutomationSchedule(schedule)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--skip-note-on-no-reply on needs a schedule, --runs-in new, --results-to chat and Let the bot react off.'
    )
  }
  const capabilities = await readAutomationHostCapabilities(client)
  if (!capabilities.includes(AUTOMATION_SKIP_NOTE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      "Update the host's Orca before using --skip-note-on-no-reply on."
    )
  }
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
    '--results-to must be chat, thread, owner, none, channel:<channel> or linear:<issue>'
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
  const note = noteFlag(flags)
  const agentEdit = await resolveBotAgentSetupEdit(client, flags)
  if (!selector) {
    if (note.skipNoteOnNoReply !== undefined) {
      throw new RuntimeClientError('invalid_argument', '--skip-note-on-no-reply needs --bot')
    }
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
  const asked = parseResultsTo(getOptionalStringFlagAllowingEmpty(flags, 'results-to'))
  // Listing first also refuses a host without bots, which would drop the bot and target cwd.
  const bot = await findBot(client, selector)
  if (asked === 'thread' && !runsInChoice.chat && !bot.threadReplies && !hostAnswersThreads(on)) {
    throw new RuntimeClientError('invalid_argument', THREAD_REPLIES_UNSUPPORTED)
  }
  const resultsTo =
    asked ?? (once ? 'chat' : defaultResultsTo(runsIn, on, schedule, bot.threadReplies))
  const target = withAgentSetup(
    { botId: bot.id, ...runsInChoice, resultsTo, ...note },
    agentEdit,
    bot
  )
  await assertNoteFlagSupported(client, target, schedule)
  return { bot, target }
}

type BotTargetEdits = Partial<
  Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo' | 'skipNoteOnNoReply'>
>

/** Parse target changes before any host call, so a bad one fails first. */
export function getBotTargetEditFlags(flags: Map<string, string | boolean>): BotTargetEdits {
  return {
    ...noteFlag(flags),
    // A new --runs-in replaces the saved chat, so one without chat:<id> clears it.
    ...(flags.has('runs-in')
      ? { chat: undefined, ...parseRunsIn(getRequiredStringFlag(flags, 'runs-in'), 'new') }
      : {}),
    ...(flags.has('results-to')
      ? { resultsTo: parseResultsTo(getRequiredStringFlag(flags, 'results-to')) ?? 'chat' }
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
  if (Object.keys(edits).length === 0 && !agentEdit) {
    return undefined
  }
  if (!automation.bot) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--runs-in, --results-to, --skip-note-on-no-reply, --agent, --model and --effort apply only to a bot's automation"
    )
  }
  return withAgentSetup({ ...automation.bot, ...edits }, agentEdit, bot)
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
  const item = await automationItemFlag(client, flags, bot.id)
  const runsInDefault = !flags.has('runs-in') || (once && target.runsIn === 'chat' && !target.chat)
  const saved = await client.call('automation.create', {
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
