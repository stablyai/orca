// A rule's `from` and `exceptFrom` as each source's user ids. What a person or bot wrote (@name, a
// name, or an id) is looked up among the people the bot's connector sees, through Orca Cloud.
import {
  isCloudEventTrigger,
  type AutomationCloudEventTrigger,
  type AutomationEventTrigger
} from '#shared/automation-event-triggers'
import { rulePeople, withTriggerNames } from '#shared/automation-trigger-filters'
import {
  needsCiFinished,
  needsGitHub2,
  needsReleases,
  needsWorkflows
} from '#shared/automation-github-triggers'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { TEAMS_ID_PATTERN } from '#shared/connector-bot-teams-contract'
import { botLinearWorkspaces, botMembersFrom, botSlackApps, type Bot } from '#shared/bot-types'
import type { BotsCloudClient } from '../connector-cloud/bots-cloud-client'

type Person = { id: string; name: string }
/** The people a source lists for the query; null when Orca Cloud can't say now. */
export type TriggerPeopleSearch = (
  source: AutomationCloudEventTrigger['source'],
  query: string
) => Promise<Person[] | null>

const PERSON_ID: Record<AutomationCloudEventTrigger['source'], RegExp> = {
  // Full-length ids only (as LEGACY_PLACE_PATTERNS.slack): short caps words like BILL or WEI are names.
  slack: /^[UWB][A-Z0-9]{8,}$/,
  github: /^\d+$/,
  linear: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  teams: TEAMS_ID_PATTERN
}

// Slack member search labels apps with a trailing "(app)" suffix.
const SLACK_APP_NAME_SUFFIX = /\s+\(app\)$/i

function matchesPersonName(
  source: AutomationCloudEventTrigger['source'],
  listed: Person,
  query: string,
  fold: (text: string) => string
): boolean {
  const wanted = fold(query)
  const name = fold(listed.name)
  if (name === wanted) {
    return true
  }
  if (source !== 'slack' || wanted.length === 0) {
    return false
  }
  const bare = name.replace(SLACK_APP_NAME_SUFFIX, '')
  return bare !== name && bare === wanted
}

const OWN_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't take from=me yet: leave it out, or try again after it updates."

/**
 * A new rule that your own pull requests start is refused where Orca Cloud can't take it: an older
 * cloud drops `fromOwner` and never sends them. One already saved stays, as the people filters do.
 */
function assertOwnTriggers(
  takesOwn: boolean,
  on: readonly AutomationEventTrigger[] | undefined,
  saved: readonly AutomationEventTrigger[] = []
): void {
  const kept = new Set(
    saved.flatMap((rule) => (isCloudEventTrigger(rule) && rule.fromOwner ? [rule.id] : []))
  )
  const added = (on ?? []).some(
    (rule) => isCloudEventTrigger(rule) && rule.fromOwner && !kept.has(rule.id)
  )
  if (added && !takesOwn) {
    throw new Error(OWN_TRIGGERS_UNSUPPORTED)
  }
}

const GITHUB2_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't send that GitHub event (or label=) yet: wait on another event, or try again after it updates."

/** A new rule this host's Orca Cloud can't send is refused (an older cloud keeps it and never fires
 *  it); one already saved stays. */
function refuseNewRules(
  takes: boolean,
  needs: (rule: AutomationEventTrigger) => boolean,
  refusal: string,
  on: readonly AutomationEventTrigger[] | undefined,
  saved: readonly AutomationEventTrigger[]
): void {
  const kept = new Set(saved.filter(needs).map((rule) => rule.id))
  if (!takes && (on ?? []).some((rule) => needs(rule) && !kept.has(rule.id))) {
    throw new Error(refusal)
  }
}

const WORKFLOW_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't send github.workflow_finished yet: make it a reminder at the time the run should be done (--once --by), or try again after it updates."

const CI_FINISHED_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't send github.ci_finished yet: wait on github.ci_passed and github.ci_failed instead, or try again after it updates."

const RELEASE_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't send github.release_published yet, so it would never start. Nothing was saved."

const PROJECT_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't take project= yet: narrow by team with in=, or try again after it updates."

const needsProject = (rule: AutomationEventTrigger) =>
  isCloudEventTrigger(rule) && (rule.project?.length ?? 0) > 0

const TEAMS_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't send events of Microsoft Teams. Nothing was saved."

const EXCEPT_TRIGGERS_UNSUPPORTED =
  "This computer's Orca Cloud doesn't take except= yet: leave it out, or try again after it updates."

const needsExcept = (rule: AutomationEventTrigger) =>
  isCloudEventTrigger(rule) && (rule.exceptFrom?.length ?? 0) > 0

/** What this host's Orca Cloud takes: rules on your own pull requests (`triggers.own`), GitHub's
 *  newer events and label= (`triggers.github2`), finished workflow runs (`triggers.workflows`),
 *  finished CI (`triggers.ci_finished`), releases (`triggers.releases`), except=
 *  (`triggers.except`) and Linear's project= (`triggers.project`). */
type CloudTriggers = {
  own: boolean
  github2: boolean
  workflows: boolean
  ciFinished: boolean
  releases: boolean
  except: boolean
  project: boolean
  /** Rules about a channel in Teams (`triggers.teams`). */
  teams?: boolean
}

/** Before Orca Cloud says what it takes: no rule that needs it. */
export const NO_CLOUD_TRIGGERS: CloudTriggers = {
  own: false,
  github2: false,
  workflows: false,
  ciFinished: false,
  releases: false,
  except: false,
  project: false
}

/** The refusals above, for the rules this host's Orca Cloud takes as `takes` says. */
export function assertCloudTakesTriggers(
  takes: CloudTriggers,
  on: readonly AutomationEventTrigger[] | undefined,
  saved: readonly AutomationEventTrigger[] = []
): void {
  assertOwnTriggers(takes.own, on, saved)
  refuseNewRules(takes.github2, needsGitHub2, GITHUB2_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(takes.workflows, needsWorkflows, WORKFLOW_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(takes.ciFinished, needsCiFinished, CI_FINISHED_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(takes.releases, needsReleases, RELEASE_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(takes.except, needsExcept, EXCEPT_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(takes.project, needsProject, PROJECT_TRIGGERS_UNSUPPORTED, on, saved)
  refuseNewRules(
    takes.teams === true,
    ({ source }) => source === 'teams',
    TEAMS_TRIGGERS_UNSUPPORTED,
    on,
    saved
  )
}

const TRIGGER_PEOPLE_UNSUPPORTED =
  "This computer's Orca Cloud doesn't take from= or on=mine yet: leave them out, or try again after it updates."

/**
 * Each rule's `from` and `exceptFrom` as ids, with the names they were found by, keeping what was
 * saved; a name that matches no one person exactly is refused with who it could be. Null search:
 * Orca Cloud doesn't take these filters yet, so a new one is refused rather than saved for a cloud
 * that would ignore it.
 */
export async function withTriggerPeople(
  search: TriggerPeopleSearch | null,
  on: AutomationEventTrigger[] | undefined,
  saved: readonly AutomationEventTrigger[] = []
): Promise<AutomationEventTrigger[] | undefined> {
  if (!on) {
    return on
  }
  const personKey = (source: AutomationCloudEventTrigger['source'], id: string) =>
    `${source}\0${id}`
  const kept = new Set(
    saved.flatMap((rule) =>
      isCloudEventTrigger(rule) ? rulePeople(rule).map((id) => personKey(rule.source, id)) : []
    )
  )
  const savedNames = new Map<string, string>(
    saved.flatMap((rule) =>
      isCloudEventTrigger(rule) && rule.names
        ? Object.entries(rule.names).map(
            ([id, name]) => [personKey(rule.source, id), name] as const
          )
        : []
    )
  )
  const keptMine = new Set(
    saved.flatMap((rule) => (!isCloudEventTrigger(rule) || !rule.onOwnerMessage ? [] : [rule.id]))
  )
  return await Promise.all(
    on.map(async (rule): Promise<AutomationEventTrigger> => {
      if (!isCloudEventTrigger(rule)) {
        return rule
      }
      if (rule.onOwnerMessage && !search && !keptMine.has(rule.id)) {
        throw new Error(TRIGGER_PEOPLE_UNSUPPORTED)
      }
      if (!rule.from?.length && !rule.exceptFrom?.length) {
        return rule
      }
      const found: Record<string, string> = {}
      const idsOf = async (written: readonly string[] | undefined) => {
        if (!written?.length) {
          return undefined
        }
        const people = await Promise.all(
          written.map(async (who) => {
            const key = personKey(rule.source, who)
            return kept.has(key)
              ? { id: who, name: savedNames.get(key) }
              : await person(search, rule.source, who)
          })
        )
        for (const each of people) {
          if (each.name) {
            found[each.id] = each.name
          }
        }
        return [...new Set(people.map((each) => each.id))].sort()
      }
      const [from, exceptFrom] = await Promise.all([idsOf(rule.from), idsOf(rule.exceptFrom)])
      return withTriggerNames(
        { ...rule, ...(from ? { from } : {}), ...(exceptFrom ? { exceptFrom } : {}) },
        { ...rule.names, ...found }
      )
    })
  )
}

// An id as written carries no name: the cloud's people search matches names only.
async function person(
  search: TriggerPeopleSearch | null,
  source: AutomationCloudEventTrigger['source'],
  written: string
): Promise<{ id: string; name?: string }> {
  if (!search) {
    throw new Error(TRIGGER_PEOPLE_UNSUPPORTED)
  }
  if (PERSON_ID[source].test(written)) {
    return { id: written }
  }
  const query = written.replace(/^@/, '').trim()
  const found = await search(source, query)
  if (found === null) {
    throw new Error(`Orca Cloud couldn't look up "${written}" right now. Try again in a moment.`)
  }
  // One id is one person, however many of the bot's workspaces list them (a Slack Enterprise Grid user).
  const matching = (fold: (text: string) => string) =>
    found.filter((listed) => matchesPersonName(source, listed, query, fold))
  const sameLetters = matching((text) => text.toLowerCase())
  // Names that only fold alike can be two people, so folding counts only when nobody has the typed name.
  const exact = sameLetters.length > 0 ? sameLetters : matching(foldSearchText)
  const [only] = exact
  if (only && exact.every((person) => person.id === only.id)) {
    return only
  }
  // The digit keeps caps names such as BERNADETTE from being saved as ids.
  if (
    exact.length === 0 &&
    source !== 'github' &&
    /\d/.test(query) &&
    PERSON_ID[source].test(query)
  ) {
    return { id: query }
  }
  const listed = [
    ...new Map((exact.length > 0 ? exact : found).map((person) => [person.id, person])).values()
  ]
    .slice(0, 10)
    .map((person) => `${person.id} (${person.name})`)
  throw new Error(
    listed.length === 0
      ? `No one the bot sees in ${source} is named "${written}".`
      : `"${written}" names no one person exactly; pass one of these ids: ${listed.join(', ')}`
  )
}

/**
 * The people each of the bot's connectors lists, through Orca Cloud, in every workspace it is in; one
 * name under two ids is two people. Null only when no workspace could say.
 */
export function cloudTriggerPeopleSearch(
  client: BotsCloudClient,
  bot: Pick<Bot, 'id' | 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'members'>
): TriggerPeopleSearch {
  return async (source, query) => {
    // Orca Cloud keeps no names of Teams: only who is on Who can ask has one, on this computer.
    if (source === 'teams') {
      return botMembersFrom(bot.members ?? [], 'teams').map(({ id, name }) => ({ id, name }))
    }
    const lookups =
      source === 'slack'
        ? botSlackApps(bot).map((app) => client.slackMembers(bot.id, query, app.teamId, true))
        : source === 'linear'
          ? botLinearWorkspaces(bot).map((linear) =>
              client.linearMembers(linear.workspaceId, query)
            )
          : [client.githubUsers(query)]
    const listed = await Promise.all(lookups)
    return listed.some((result) => result.ok)
      ? listed.flatMap((result) => (result.ok ? result.value.members : []))
      : null
  }
}
