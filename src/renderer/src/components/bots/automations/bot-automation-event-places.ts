// Where an event rule listens and whose events it takes, in words: the names saved with the rule,
// or plain words for a rule saved before names. Never a raw id.
import { getIntlLocale, translate } from '@/i18n/i18n'
import type { AutomationConnectorEventTrigger } from '../../../../../shared/automation-event-triggers'
import type { AutomationGoogleTrigger } from '../../../../../shared/automation-google-triggers'
import type { AutomationFleetTrigger } from '#shared/automation-fleet-triggers'
import { isConnectorWorkspaceRef, isRefOf } from '../../../../../shared/connector-place-names'

type Rule = Pick<
  AutomationConnectorEventTrigger,
  'source' | 'in' | 'project' | 'subject' | 'from' | 'exceptFrom' | 'fromOwner' | 'names'
>

// Ids that read as themselves: "owner/name" repos, "ENG" teams, "ENG-42" or "owner/name#4" subjects.
function nameOf(rule: Rule, value: string): string | null {
  return (
    rule.names?.[value] ?? (rule.source !== 'slack' && !isRefOf(rule.source, value) ? value : null)
  )
}

function unnamedPlaces(source: Rule['source'], count: number): string {
  switch (source) {
    case 'slack':
      return translate('automations.botEvents.unnamed.slackChannel', '{{count}} Slack channels', {
        count,
        defaultValue_one: 'a Slack channel'
      })
    case 'github':
      return translate('automations.botEvents.unnamed.githubRepo', '{{count}} repositories', {
        count,
        defaultValue_one: 'a repository'
      })
    case 'linear':
      return translate('automations.botEvents.unnamed.linearTeam', '{{count}} Linear teams', {
        count,
        defaultValue_one: 'a Linear team'
      })
    case 'lark':
      return translate(
        'automations.botEvents.unnamed.larkGroup',
        '{{count}} Feishu / Lark groups',
        { count, defaultValue_one: 'a Feishu / Lark group' }
      )
    case 'telegram':
      return translate('automations.botEvents.unnamed.telegramGroup', '{{count}} Telegram groups', {
        count,
        defaultValue_one: 'a Telegram group'
      })
    case 'teams':
      return translate(
        'automations.botEvents.unnamed.teamsChannel',
        '{{count}} Microsoft Teams channels',
        { count, defaultValue_one: 'a Microsoft Teams channel' }
      )
  }
}

// A whole workspace as a place: for GitHub, the account (organization or user) the app is installed on.
function unnamedWorkspaces(source: Rule['source'], count: number): string {
  switch (source) {
    case 'slack':
      return translate(
        'automations.botEvents.unnamed.slackWorkspace',
        '{{count}} Slack workspaces',
        { count, defaultValue_one: 'a Slack workspace' }
      )
    case 'github':
      return translate('automations.botEvents.unnamed.githubAccount', '{{count}} GitHub accounts', {
        count,
        defaultValue_one: 'a GitHub account'
      })
    case 'linear':
      return translate(
        'automations.botEvents.unnamed.linearWorkspace',
        '{{count}} Linear workspaces',
        { count, defaultValue_one: 'a Linear workspace' }
      )
    case 'lark':
      return translate('automations.botEvents.unnamed.larkApp', '{{count}} Feishu / Lark apps', {
        count,
        defaultValue_one: 'a Feishu / Lark app'
      })
    case 'telegram':
      return translate('automations.botEvents.unnamed.telegramBot', '{{count}} Telegram bots', {
        count,
        defaultValue_one: 'a Telegram bot'
      })
    // No rule listens in a whole company.
    case 'teams':
      return unnamedPlaces(source, count)
  }
}

/** Names first, the rest counted: "#orca and 1 more". */
function namedAndMore(names: string[], unnamed: number): string {
  const joined = names.join(', ')
  return unnamed === 0
    ? joined
    : translate('automations.botEvents.andMore', '{{names}} and {{count}} more', {
        names: joined,
        count: unnamed
      })
}

/** Names first; the rest counted ("#orca and 1 more"), or wholly in words when none is named. */
function listed(names: string[], unnamed: number, unnamedWords: string): string {
  return names.length === 0 ? unnamedWords : namedAndMore(names, unnamed)
}

/** "2 repositories", "a Slack workspace", or both kinds joined: "a Slack channel and a Slack workspace". */
function unnamedPlacesAndWorkspaces(source: Rule['source'], refs: string[]): string {
  const workspaces = refs.filter(isConnectorWorkspaceRef).length
  const places = refs.length - workspaces
  if (workspaces === 0) {
    return unnamedPlaces(source, places)
  }
  if (places === 0) {
    return unnamedWorkspaces(source, workspaces)
  }
  return new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format([
    unnamedPlaces(source, places),
    unnamedWorkspaces(source, workspaces)
  ])
}

/** People any one of whom starts it: "you or Dana", "you, Nora, or Dana"; the rest counted ("Nora
 *  or 2 others"), or wholly in words when none is named. */
function eitherOf(names: string[], unnamed: number, unnamedWords: string): string {
  if (names.length === 0) {
    return unnamedWords
  }
  const joined = new Intl.ListFormat(getIntlLocale(), { type: 'disjunction' }).format(names)
  return unnamed === 0
    ? joined
    : translate('automations.botEvents.orMore', '{{names}} or {{count}} others', {
        names: joined,
        count: unnamed,
        defaultValue_one: '{{names}} or {{count}} other'
      })
}

/** "in #orca", "in stablyai/orca", or "in a Slack channel" for a rule saved before names. */
export function placesPhrase(rule: Rule): string | null {
  if (!rule.in?.length) {
    return null
  }
  const names = rule.in.flatMap((place) => nameOf(rule, place) ?? [])
  return translate('automations.botEvents.in', 'in {{places}}', {
    places:
      names.length === 0
        ? unnamedPlacesAndWorkspaces(rule.source, rule.in)
        : namedAndMore(names, rule.in.length - names.length)
  })
}

/** "in project Web App", or "in a Linear project" for a rule saved without names. */
export function projectPhrase(rule: Rule): string | null {
  if (!rule.project?.length) {
    return null
  }
  const names = rule.project.flatMap((project) => rule.names?.[project] ?? [])
  const unnamed = rule.project.length - names.length
  const unnamedWords = translate(
    'automations.botEvents.unnamed.linearProject',
    '{{count}} Linear projects',
    { count: unnamed, defaultValue_one: 'a Linear project' }
  )
  return names.length === 0
    ? translate('automations.botEvents.in', 'in {{places}}', { places: unnamedWords })
    : translate('automations.botEvents.project', 'in project {{projects}}', {
        projects: listed(names, unnamed, unnamedWords)
      })
}

/** "in a thread in #orca" for a Slack thread; "on ENG-42" or "on stablyai/orca#12" otherwise. */
export function subjectPhrase(rule: Rule): string | null {
  if (!rule.subject) {
    return null
  }
  const name = nameOf(rule, rule.subject)
  if (rule.source === 'slack') {
    return name
      ? translate('automations.botEvents.slackThread', 'in a thread in {{channel}}', {
          channel: name
        })
      : translate('automations.botEvents.slackThreadUnnamed', 'in a thread in a Slack channel')
  }
  if (rule.source === 'teams') {
    // A thread has no name of its own; its rule may name the channel it is in.
    const channel = rule.in?.find((place) => rule.subject?.startsWith(`${place}:`))
    return translate('automations.botEvents.slackThread', 'in a thread in {{channel}}', {
      channel: name ?? (channel && nameOf(rule, channel)) ?? unnamedPlaces(rule.source, 1)
    })
  }
  if (rule.source === 'telegram') {
    return translate('automations.botEvents.telegramTopic', 'in a topic in {{group}}', {
      group: name ?? unnamedPlaces(rule.source, 1)
    })
  }
  return translate('automations.botEvents.subject', 'on {{subject}}', {
    subject:
      name ??
      (rule.source === 'github'
        ? translate('automations.botEvents.unnamed.githubSubject', 'an issue or pull request')
        : translate('automations.botEvents.unnamed.linearSubject', 'a Linear issue'))
  })
}

/** "from Nora or Sam", "from you" for your own pull requests, or "from 2 people" for a rule saved
 *  before names. */
export function peoplePhrase(rule: Rule): string | null {
  const own = rule.fromOwner === true
  const from = rule.from ?? []
  if (from.length === 0 && !own) {
    return null
  }
  const names = [
    ...(own ? [translate('automations.botEvents.you', 'you')] : []),
    ...from.flatMap((person) => rule.names?.[person] ?? [])
  ]
  const unnamed = from.length + (own ? 1 : 0) - names.length
  return translate('automations.botEvents.from', 'from {{people}}', {
    people: eitherOf(
      names,
      unnamed,
      translate('automations.botEvents.unnamed.people', '{{count}} people', {
        count: unnamed,
        defaultValue_one: '{{count}} person'
      })
    )
  })
}

/** "except Sam", or "except 2 people" for a rule saved before names. */
export function exceptPhrase(rule: Rule): string | null {
  const except = rule.exceptFrom ?? []
  if (except.length === 0) {
    return null
  }
  const names = except.flatMap((person) => rule.names?.[person] ?? [])
  const unnamed = except.length - names.length
  return translate('automations.botEvents.except', 'except {{people}}', {
    people: listed(
      names,
      unnamed,
      translate('automations.botEvents.unnamed.people', '{{count}} people', {
        count: unnamed,
        defaultValue_one: '{{count}} person'
      })
    )
  })
}

/** "on build-box-1", "in pool ci-pool": where a fleet rule listens. */
export function fleetTriggerPhrases(
  rule: Pick<AutomationFleetTrigger, 'hosts' | 'pools'>
): string[] {
  return [
    ...(rule.hosts?.length
      ? [
          translate('bots.automations.fleet.hosts', 'on {{hosts}}', {
            hosts: rule.hosts.join(', ')
          })
        ]
      : []),
    ...(rule.pools?.length
      ? [
          translate('bots.automations.fleet.pools', 'in pool {{pools}}', {
            pools: rule.pools.join(', ')
          })
        ]
      : [])
  ]
}

/** A Gmail or Calendar rule's filters: "from sam@x.com", "subject containing “invoice”", "10 min before". */
export function googleTriggerPhrases(rule: AutomationGoogleTrigger): string[] {
  if (rule.source === 'calendar') {
    return [
      translate('bots.automations.google.minutesBefore', '{{count}} min before', {
        count: rule.minutesBefore
      }),
      ...(rule.calendar
        ? [
            translate('bots.automations.google.calendar', 'on {{calendar}}', {
              calendar: rule.calendar
            })
          ]
        : [])
    ]
  }
  return [
    ...(rule.from?.length
      ? [translate('bots.automations.google.from', 'from {{who}}', { who: rule.from.join(', ') })]
      : []),
    ...(rule.to?.length
      ? [translate('bots.automations.google.to', 'to {{who}}', { who: rule.to.join(', ') })]
      : []),
    ...(rule.subjectContains
      ? [
          translate('bots.automations.google.subject', 'subject containing “{{text}}”', {
            text: rule.subjectContains
          })
        ]
      : []),
    ...(rule.label
      ? [translate('bots.automations.google.label', 'labelled {{label}}', { label: rule.label })]
      : [])
  ]
}
