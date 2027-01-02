// `--on "<source>.<event> in=... contains=... subject=..."`: one event trigger, written by a bot or a person.
import { createHash } from 'node:crypto'
import {
  AUTOMATION_EVENT_KINDS,
  isWebhookTrigger,
  type AutomationConnectorEventTrigger,
  type AutomationEventTrigger,
  type CloudEventSource,
  type ConnectorEventSource
} from '../../shared/automation-event-triggers'
import { legacyPlaceOf, legacySubjectOf } from '../../shared/connector-place-names'
import { RuntimeClientError } from '../runtime/connection/types'
import * as own from './automation-own-trigger-spec'
import { offeredEvents } from './automation-offered-events'

export { offeredEvents }
import { parseRunFilter } from './automation-workflow-run-spec'
import { EVENT_WORDS } from './automation-event-words'
import {
  describeWebhookTrigger,
  formatWebhookTrigger,
  parseWebhookTrigger
} from '../webhooks/webhook-trigger-spec'
import {
  describeGoogleTrigger,
  formatGoogleTrigger,
  parseGoogleTrigger
} from '../google/google-event-trigger-spec'
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import { isFleetTrigger } from '#shared/automation-fleet-triggers'
import {
  describeFleetTrigger,
  formatFleetTrigger,
  isFleetHead,
  parseFleetTrigger
} from '../fleet/fleet-event-trigger-spec'

const FILTER_KEYS = [
  'in',
  'project',
  'contains',
  'subject',
  'from',
  'except',
  'on',
  'label',
  'run'
] as const
type FilterKey = (typeof FILTER_KEYS)[number]

// A word, or key="quoted value" where \", \\ and \! drop the backslash (interactive bash keeps the one in \!).
const TOKEN = /([a-z-]+)="((?:[^"\\]|\\.)*)"|(\S+)/g

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function tokensOf(spec: string): RegExpMatchArray[] {
  const tokens = [...spec.matchAll(TOKEN)]
  for (const token of tokens) {
    if (token.index > 0 && !/\s/.test(spec[token.index - 1])) {
      throw invalid(`--on "${spec}" needs whitespace between filters.`)
    }
    // An unfinished quoted value must not fall through to the bare-word alternative.
    if (token[3] && /^[a-z-]+="/.test(token[3])) {
      throw invalid(`--on "${spec}" needs a closing double quote for its filter value.`)
    }
  }
  return tokens
}

const EVENTS: Pick<AutomationConnectorEventTrigger, 'source' | 'event'>[] = [
  ...AUTOMATION_EVENT_KINDS.slack.map((event) => ({ source: 'slack' as const, event })),
  ...AUTOMATION_EVENT_KINDS.github.map((event) => ({ source: 'github' as const, event })),
  ...AUTOMATION_EVENT_KINDS.linear.map((event) => ({ source: 'linear' as const, event })),
  ...AUTOMATION_EVENT_KINDS.lark.map((event) => ({ source: 'lark' as const, event })),
  ...AUTOMATION_EVENT_KINDS.telegram.map((event) => ({ source: 'telegram' as const, event })),
  ...AUTOMATION_EVENT_KINDS.teams.map((event) => ({ source: 'teams' as const, event }))
]

function eventOf(head: string): Pick<AutomationConnectorEventTrigger, 'source' | 'event'> {
  const known = EVENTS.find(({ source, event }) => `${source}.${event}` === head)
  if (!known) {
    throw invalid(
      `Unknown event "${head}". Run \`orca automations trigger-options\` for the events each source has.`
    )
  }
  return known
}

/** Each `key=value` after the event, in order, with how it was written. */
function entriesOf(
  spec: string,
  tokens: RegExpMatchArray[]
): [key: string, value: string, written: string][] {
  return tokens.map(([, quotedKey, quoted, word]) => {
    if (quotedKey !== undefined) {
      return [quotedKey, quoted.replace(/\\(["\\!])/g, '$1'), quotedKey]
    }
    if (!word.includes('=')) {
      throw invalid(`Unknown filter "${word}" in --on "${spec}". Filters are written key=value.`)
    }
    return [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1), word]
  })
}

function filtersOf(spec: string, tokens: RegExpMatchArray[]): Map<FilterKey, string> {
  const filters = new Map<FilterKey, string>()
  for (const [key, value, written] of entriesOf(spec, tokens)) {
    const known = FILTER_KEYS.find((entry) => entry === key)
    if (!known) {
      throw invalid(
        `Unknown filter "${written}" in --on "${spec}". Use in=, project=, contains=, subject=, from=, except=, on=mine, label= or run=.`
      )
    }
    if (filters.has(known) || !value) {
      throw invalid(`--on "${spec}" needs one value for ${known}=.`)
    }
    filters.set(known, value)
  }
  return filters
}

function quoteValue(value: string): string {
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

/** The trigger as an --on value; parsing it gives the same trigger back. */
export function formatAutomationEventTrigger(trigger: AutomationEventTrigger): string {
  if (isWebhookTrigger(trigger)) {
    return formatWebhookTrigger(trigger)
  }
  if (isGoogleTrigger(trigger)) {
    return formatGoogleTrigger(trigger)
  }
  if (isFleetTrigger(trigger)) {
    return formatFleetTrigger(trigger)
  }
  return [
    `${trigger.source}.${trigger.event}`,
    ...(trigger.in?.length ? [`in=${quoteValue(trigger.in.join(','))}`] : []),
    ...(trigger.project?.length ? [`project=${quoteValue(trigger.project.join(','))}`] : []),
    ...(trigger.textContains ? [`contains=${quoteValue(trigger.textContains)}`] : []),
    ...(trigger.label ? [`label=${quoteValue(trigger.label)}`] : []),
    ...(trigger.run ? [`run=${trigger.run}`] : []),
    ...(trigger.subject ? [`subject=${quoteValue(trigger.subject)}`] : []),
    ...own.peopleFilters(trigger, quoteValue),
    ...(trigger.onOwnerMessage ? ['on=mine'] : [])
  ].join(' ')
}

export function parseAutomationEventTrigger(spec: string): AutomationEventTrigger {
  const [head, ...rest] = tokensOf(spec)
  if (!head || head[3] === undefined) {
    throw invalid(`--on needs an event such as slack.mentioned, not "${spec}".`)
  }
  if (head[3] === 'webhook.call') {
    return parseWebhookTrigger(spec, entriesOf(spec, rest))
  }
  if (head[3] === 'gmail.new_email' || head[3] === 'calendar.starting_soon') {
    return parseGoogleTrigger(spec, head[3], entriesOf(spec, rest))
  }
  if (isFleetHead(head[3])) {
    return parseFleetTrigger(spec, head[3], entriesOf(spec, rest))
  }
  const filters = filtersOf(spec, rest)
  const sourceEvent = eventOf(head[3])
  const onSubject = filters.get('subject')?.trim()
  // A blank subject would silently widen the rule to every thread, issue or pull request.
  if (onSubject === '') {
    throw invalid(`--on "${spec}" needs one value for subject=.`)
  }
  // The host looks up a place in its own chat apps by what was written.
  const cloudSource =
    sourceEvent.source === 'lark' || sourceEvent.source === 'telegram' ? null : sourceEvent.source
  const ids = parsePlaces(spec, cloudSource, filters.get('in'))
  const projects = parseProjects(spec, sourceEvent.source, filters.get('project'))
  const { others, fromOwner } = own.parseFromPeople(spec, sourceEvent, filters.get('from'))
  const except = own.parseExceptPeople(spec, filters.get('except'))
  const onMine = parseOnMine(spec, head[3], filters.get('on'))
  const label = parseLabel(spec, head[3], filters.get('label'))
  const waited = parseRunFilter(spec, head[3], filters.get('run'), ids)
  // Assigned onto the event, so the trigger stays one source's shape.
  const trigger: AutomationConnectorEventTrigger = Object.assign(
    { id: '' },
    sourceEvent,
    (waited.in ?? ids)?.length ? { in: [...new Set(waited.in ?? ids)].sort() } : {},
    projects ? { project: [...new Set(projects)].sort() } : {},
    filters.has('contains') ? { textContains: filters.get('contains') } : {},
    label ? { label } : {},
    waited.run ? { run: waited.run } : {},
    onSubject
      ? { subject: (cloudSource && legacySubjectOf(cloudSource, onSubject)) || onSubject }
      : {},
    others?.length ? { from: [...new Set(others)].sort() } : {},
    except ? { exceptFrom: except } : {},
    onMine ? { onOwnerMessage: true as const } : {},
    fromOwner ? { fromOwner: true as const } : {}
  )
  trigger.id = ruleIdOf(trigger)
  return trigger
}

function parsePlaces(
  spec: string,
  cloudSource: CloudEventSource | null,
  raw: string | undefined
): string[] | undefined {
  // An id or key in its one spelling, so one rule has one id; the host looks the rest up as refs.
  const places = raw
    ?.split(',')
    .map((place) => (cloudSource && legacyPlaceOf(cloudSource, place)) || place.trim())
  // A blank place would silently widen the rule to everywhere.
  if (places?.some((place) => !place)) {
    throw invalid(`--on "${spec}" needs in= to list places, separated by commas.`)
  }
  return places
}

function parseProjects(
  spec: string,
  source: ConnectorEventSource,
  raw: string | undefined
): string[] | undefined {
  const projects = raw?.split(',').map((project) => project.trim())
  if (projects && source !== 'linear') {
    throw invalid(`--on "${spec}": project= is for Linear events only.`)
  }
  // A blank project would silently widen the rule to every project.
  if (projects?.some((project) => !project)) {
    throw invalid(`--on "${spec}" needs project= to list projects, separated by commas.`)
  }
  return projects
}

function parseOnMine(spec: string, event: string, raw: string | undefined): boolean {
  if (raw !== undefined && (raw !== 'mine' || event !== 'slack.reaction')) {
    throw invalid(
      `--on "${spec}": on=mine is for slack.reaction only, for reactions on your own messages.`
    )
  }
  return raw !== undefined
}

function parseLabel(spec: string, event: string, raw: string | undefined): string | undefined {
  const label = raw?.trim()
  if (label !== undefined && event !== 'github.labeled') {
    throw invalid(`--on "${spec}": label= is for github.labeled only.`)
  }
  // A blank label would silently widen the rule to every label.
  if (label === '') {
    throw invalid(`--on "${spec}" needs label= to name a label.`)
  }
  return label
}

/** The same rule keeps its id, so run history and the cloud's copy still name it after an edit; the
 *  later filters join it only when set, so rules without them keep theirs. */
function ruleIdOf(trigger: AutomationConnectorEventTrigger): string {
  const {
    source,
    event,
    in: where,
    textContains,
    subject,
    from,
    onOwnerMessage,
    label: named,
    run,
    project
  } = trigger
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        source,
        event,
        where ?? [],
        textContains ?? '',
        subject ?? '',
        ...(from || onOwnerMessage ? [from ?? [], onOwnerMessage === true] : []),
        ...own.ownIdParts(trigger),
        ...(named ? [`label:${named.toLowerCase()}`] : []),
        ...(run ? [`run:${run}`] : []),
        ...(project ? [`project:${project.join(',')}`] : [])
      ])
    )
    .digest('hex')
  return `on-${digest.slice(0, 16)}`
}

/** What starts it, in words: "your owner is mentioned in a channel the bot is in, in C0123, containing "deploy"". */
export function describeAutomationEventTrigger(trigger: AutomationEventTrigger): string {
  if (isWebhookTrigger(trigger)) {
    return describeWebhookTrigger(trigger)
  }
  if (isGoogleTrigger(trigger)) {
    return describeGoogleTrigger(trigger)
  }
  if (isFleetTrigger(trigger)) {
    return describeFleetTrigger(trigger)
  }
  const words: Record<string, string> = EVENT_WORDS[trigger.source]
  return [
    words[trigger.event] ?? `${trigger.source}.${trigger.event}`,
    ...(trigger.in?.length ? [`in ${trigger.in.join(', ')}`] : []),
    ...(trigger.project?.length ? [`in project ${trigger.project.join(', ')}`] : []),
    ...(trigger.subject ? [`on ${trigger.subject}`] : []),
    ...(trigger.textContains ? [`containing "${trigger.textContains}"`] : []),
    ...(trigger.label ? [`labeled "${trigger.label}"`] : []),
    ...(trigger.run ? [`run ${trigger.run}`] : []),
    ...(own.peopleOf(trigger).length ? [`from ${own.peopleOf(trigger, 'you').join(', ')}`] : []),
    ...(trigger.exceptFrom?.length ? [`except from ${trigger.exceptFrom.join(', ')}`] : []),
    ...(trigger.onOwnerMessage ? ['on your own messages'] : [])
  ].join(', ')
}
