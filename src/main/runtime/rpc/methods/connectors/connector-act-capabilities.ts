import {
  CONNECTOR_CLOUD_POST_CARD_FEATURE,
  CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE,
  CONNECTOR_CLOUD_REPLY_CARD_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE,
  CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE,
  CONNECTOR_CLOUD_TEAMS_FEATURE,
  listsTeams,
  type ConnectorCloudFeature
} from '#shared/connector-cloud-features'
import type { ConnectorActErrorCode } from '#shared/connector-action-contract'
import { explicitRefSourceOf, isChatAppSource } from '#shared/connectors/chat-app-registry'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import type { ConnectorAct } from '#shared/rpc-contract/connectors/connector-params'
import type { z } from 'zod'
import { ConnectorActError } from './connector-act-error'

type ActRequest = Pick<z.infer<typeof ConnectorAct>, 'source' | 'verb' | 'ref' | 'args'>

type CapabilityRule = {
  feature: string
  neededBy: (request: ActRequest) => unknown
  code: ConnectorActErrorCode
  message: string
}

const SCHEDULED_POST: CapabilityRule = {
  feature: CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE,
  neededBy: ({ args }) => args.postAt,
  code: 'cloud_lacks_schedule',
  message:
    "Orca Cloud can't post later yet; nothing was scheduled. Post it now, or try again after Orca Cloud updates."
}

const POST_CARD: CapabilityRule = {
  feature: CONNECTOR_CLOUD_POST_CARD_FEATURE,
  neededBy: ({ verb, args }) => verb === 'post' && args.card,
  code: 'cloud_lacks_post_card',
  message:
    "This connector service doesn't support cards on `orca slack post` yet. Nothing was posted."
}

const REPLY_CARD: CapabilityRule = {
  feature: CONNECTOR_CLOUD_REPLY_CARD_FEATURE,
  neededBy: ({ verb, args }) => verb !== 'post' && args.card,
  code: 'cloud_lacks_reply_card',
  message: "Orca Cloud can't post cards yet; nothing was posted. Put it in --text instead."
}

/** Off for the account, not even the words of a post leave this computer. */
const TEAMS: CapabilityRule = {
  feature: CONNECTOR_CLOUD_TEAMS_FEATURE,
  neededBy: ({ source, ref }) =>
    source === 'teams' || (ref !== undefined && explicitRefSourceOf(ref) === 'teams'),
  code: 'connector_not_connected',
  message:
    "This bot isn't connected to Microsoft Teams. Nothing was sent. Run `orca bot connectors` to see where it is."
}

/** Checked in order: a request that needs several missing features is refused for the first. */
const CAPABILITY_RULES: readonly CapabilityRule[] = [
  TEAMS,
  {
    feature: 'places' satisfies ConnectorCloudFeature,
    neededBy: ({ verb }) => verb === 'places',
    code: 'cloud_lacks_places',
    message:
      "Orca Cloud can't list the bot's workspaces yet. Update Orca, and find Slack channels with `orca slack find <name|link>`."
  },
  {
    // A titled post is an issue; a canvas or a list is titled too, and needs only Slack's verbs.
    feature: 'create' satisfies ConnectorCloudFeature,
    neededBy: ({ verb, args }) => verb === 'post' && args.title,
    code: 'cloud_lacks_create',
    message:
      "Orca Cloud can't make issues yet. Say what the issue should be instead, and try again after Orca Cloud updates."
  },
  {
    feature: 'set' satisfies ConnectorCloudFeature,
    neededBy: ({ verb }) => verb === 'set',
    code: 'cloud_lacks_set',
    message:
      "Orca Cloud can't change issues yet. Say what should change instead, and try again after Orca Cloud updates."
  },
  {
    feature: 'find.search' satisfies ConnectorCloudFeature,
    neededBy: ({ args }) => args.search,
    code: 'cloud_lacks_search',
    message:
      "Orca Cloud can't search yet. Find a channel by its name or link with `orca slack find`."
  },
  {
    feature: CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE,
    neededBy: ({ verb }) =>
      verb === 'pin' || verb === 'canvas' || verb === 'list' || verb === 'scheduled',
    code: 'cloud_lacks_slack_tools',
    message:
      "Orca Cloud can't do that in Slack yet; nothing was changed. Try again after Orca Cloud updates."
  },
  SCHEDULED_POST,
  {
    feature: 'reply.files' satisfies ConnectorCloudFeature,
    neededBy: ({ args }) => args.stage || args.files,
    code: 'cloud_lacks_reply_files',
    message:
      "Orca Cloud can't post several files in one reply yet; each file goes as its own message."
  },
  // An older cloud refuses the field outright; this says what to do instead.
  {
    feature: CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
    neededBy: ({ args }) => args.choices,
    code: 'cloud_lacks_reply_choices',
    message:
      "Orca Cloud can't put buttons on a reply yet; nothing was posted. List the options in --text and ask them to answer in words."
  },
  {
    feature: CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
    neededBy: ({ args }) => args.clearChoices,
    code: 'cloud_lacks_reply_choices',
    message: "Orca Cloud can't clear reply buttons on edit yet."
  },
  POST_CARD,
  REPLY_CARD,
  {
    // A file's bytes go straight between the CLI and the source; an older cloud took them inline.
    feature: 'files.direct' satisfies ConnectorCloudFeature,
    neededBy: ({ verb, args }) => args.upload || args.stream || (verb === 'attach' && args.files),
    code: 'cloud_lacks_direct_files',
    message:
      "Orca Cloud can't take files from this version of Orca yet; nothing was sent. Try again after Orca Cloud updates."
  }
]

function enforceRules(
  rules: readonly CapabilityRule[],
  request: ActRequest,
  features: ReadonlySet<string> | null
): void {
  const missing = rules.find((rule) => rule.neededBy(request) && !features?.has(rule.feature))
  if (missing) {
    throw new ConnectorActError(missing.code, missing.message)
  }
}

/** Refuses a request the connected cloud would not understand, saying what to do instead. */
export function requireCloudCapabilities(request: ActRequest, features: ReadonlySet<string>): void {
  if (!features.has('actions' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_actions',
      "Orca Cloud doesn't take connector actions yet. Update Orca and try again later."
    )
  }
  const { source } = request
  if (
    source &&
    source !== 'slack' &&
    isChatAppSource(source) &&
    !features.has(CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE)
  ) {
    throw new ConnectorActError(
      'cloud_lacks_actions',
      `Orca Cloud doesn't support scoped ${CONNECTOR_SOURCE_NAMES[source]} actions yet. Nothing sent. Update Orca and try again later.`
    )
  }
  enforceRules(CAPABILITY_RULES, request, features)
}

/** Before a repeat of the same request: Teams may have been switched off while it waited. */
export const stillTaken = (request: ActRequest, features: ReadonlySet<string> | null): boolean =>
  !TEAMS.neededBy(request) || listsTeams(features)

/** Asked again right before sending: a scheduled or card post, or anything for Teams, must never go
 *  to a cloud that has stopped saying it takes them. */
export function requireStillPostable(
  request: ActRequest,
  features: ReadonlySet<string> | null
): void {
  enforceRules([TEAMS, SCHEDULED_POST, POST_CARD, REPLY_CARD], request, features)
}
