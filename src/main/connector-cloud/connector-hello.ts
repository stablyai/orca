import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
// What a hello says about this machine, always within the cloud's request cap.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  CONNECTOR_ANSWER_TEXT_FEATURE,
  CONNECTOR_CLIENT_LIMITS,
  CONNECTOR_CONTRACT_VERSION,
  CONNECTOR_REPLIES_OUTBOX_FEATURE,
  CONNECTOR_RESUME_FEATURE,
  CONNECTOR_PATHS,
  ConnectorHelloResponse,
  type ConnectorBot,
  type ConnectorCloudFeature,
  type ConnectorTrigger
} from '#shared/connectors/connector-cloud-contract'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import {
  CONNECTOR_WAKE_FEATURE,
  ConnectorHelloWakeOfferSchema
} from '../../../cloud/packages/connector-contract/src/wake-messages'
import {
  CONNECTOR_CLOUD_BOT_SHARES_FEATURE,
  CONNECTOR_CLOUD_TEAMS_FEATURE,
  CONNECTOR_CLOUD_TEAMS_TRIGGERS_FEATURE,
  CONNECTOR_DISCORD_READ_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_SHARE_NAMES_FEATURE,
  CONNECTOR_SHARE_PHONES_FEATURE,
  CONNECTOR_SHARES_HELD_FEATURE,
  CONNECTOR_TEAMS_ACCESS_REQUESTS_FEATURE,
  CONNECTOR_FILES_OFFERED_FEATURE,
  CONNECTOR_TEAMS_READ_FEATURE,
  listsTeams
} from '#shared/connector-cloud-features'
import type { BotMarkNotes } from '../bots/move/bot-move-server'
import type { ConnectorResult } from './connector-cloud-request'
import { ITEM_LINKS_FEATURE } from '../../../cloud/packages/connector-contract/src/item-links'
import type { ConnectorMachine, ConnectorTransport } from './connector-machine'
import { jsonBytes } from './connector-snapshot'

// turnCancel: a cancel naming a turn is refused once that turn is no longer current. trigger: trigger
// deliveries start bot automations. webhook: so do hooks' calls, which this machine fetches and runs.
// prEvents: pull request events for its bots' workers, listed only while it takes them. batchedSends:
// a conversation's sends that queued behind its start or send come in one poll and run as one turn.
// ownDmChats: a bot start for a DM that ran in the bot's Chat opens the DM a chat of its own.
// askerNote: Orca's lines on where a bot was asked come apart from the asker's words.
// connector-wake-v1: takes a wake offer (connector-wake-channel.ts). resume: a send's `resume`
// continues a chat whose newest turn failed (external-conversation-resume.ts). bots.shares: it
// handles every share delivery (share_resolved, share_accept, share_send); said whether or not
// sharing is on, since while it is off each one is answered unsupported and the cloud keeps it.
// answers.itemLinks: an agent's item link reaches the cloud only for an item this machine has
// (connector-item-links.ts). item.ask.card: Slack item-question cards and standalone item_answer
// deliveries, listed only where this machine handles itemAnswer.
// bots.ownName: a bot without a connected account can work on GitHub and Linear under its own name.
const FEATURES = [
  'answer',
  CONNECTOR_ANSWER_TEXT_FEATURE,
  'cancel',
  'reply',
  'turnCancel',
  'trigger',
  'webhook',
  'triggerInTurn',
  'threadCatchUp',
  'batchedSends',
  'ownDmChats',
  'askerNote',
  CONNECTOR_REPLIES_OUTBOX_FEATURE,
  CONNECTOR_WAKE_FEATURE,
  CONNECTOR_RESUME_FEATURE,
  CONNECTOR_CLOUD_BOT_SHARES_FEATURE,
  CONNECTOR_SHARE_NAMES_FEATURE,
  CONNECTOR_SHARES_HELD_FEATURE,
  ITEM_LINKS_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_DISCORD_READ_FEATURE,
  CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE
]
const PROMPT_KINDS = ['approval', 'question']
// Listed by hand: a source joins only once this build's seam handles its conversations. Teams joins
// only for an account it is switched on for (`teams` below).
const SOURCES = ['slack', 'linear', 'github', 'discord']

// The answer as this machine reads it: the shared contract's wake offer beside the rest.
const ConnectorHelloAnswer = lazyZodSchema(() =>
  ConnectorHelloResponse.extend({
    wake: ConnectorHelloWakeOfferSchema,
    // Absent from a cloud that doesn't say which shares it holds; unreadable, it holds none.
    sharesHeld: z.array(z.string()).optional().catch([]),
    marks: z.record(z.string(), z.string()).optional().catch(undefined),
    deleted: z.record(z.string(), z.string()).optional().catch(undefined)
  })
)

type ConnectorHelloSaid = {
  /** Null: left out, so the cloud keeps the bots it has until its answer says whether it takes pages. */
  bots: ConnectorBot[] | null
  /** Sent in pages before the hello, which names them. */
  paged: boolean
  /** Only the first bots, to an older cloud that takes no pages. */
  cut: boolean
  triggers: ConnectorTrigger[]
  /** The key teammates seal held messages to; null from a machine without one (it holds nothing). */
  hostKey: string | null
  /** Whether this machine advertises `item.ask.card` (itemAnswer wired). */
  itemAskCard: boolean
  /** Whether this machine advertises `shares.phones`. */
  sharePhones: boolean
  /** The cloud lists Teams; before its first answer, a bot here is in a Teams company. */
  teams?: true
  /** The cloud lists Teams, by its own answer alone. */
  teamsRead?: true
}

/**
 * What the next hello says to a cloud whose last answer listed `cloudFeatures` (null before one).
 * The cloud replaces a host's bots with what a hello lists, so more than one hello holds never go as
 * a partial list a cloud with pages would read as complete: they wait for its answer, then go in
 * pages, or (to an older cloud) as the first ones in saved order, as before.
 */
export function connectorHelloSaid(
  machine: ConnectorMachine,
  cloudFeatures: ReadonlySet<string> | null
): ConnectorHelloSaid {
  const bots = machine.bots()
  // Only from a machine that takes share_send: without it, the cloud holds nothing for this machine.
  const hostKey = machine.shareSend?.hostKey() ?? null
  const itemAskCard = machine.itemAnswer !== undefined
  const sharePhones = machine.takesSharePhones?.() === true
  const teams =
    cloudFeatures?.has(CONNECTOR_CLOUD_TEAMS_FEATURE) ??
    bots.some((bot) => bot.sharedAppWorkspaces?.some(({ source }) => source === 'teams'))
  // Before the first answer they go with the bots, so a restart never tells the cloud that they are gone.
  const takesTeamsRules = cloudFeatures?.has(CONNECTOR_CLOUD_TEAMS_TRIGGERS_FEATURE) ?? teams
  const triggers = machine.triggers().filter(({ source }) => source !== 'teams' || takesTeamsRules)
  const same = {
    triggers,
    hostKey,
    itemAskCard,
    sharePhones,
    ...(teams ? { teams: true as const } : {}),
    ...(listsTeams(cloudFeatures) ? { teamsRead: true as const } : {})
  }
  const { maxHelloBots } = CONNECTOR_CLIENT_LIMITS
  if (bots.length <= maxHelloBots) {
    return { bots, paged: false, cut: false, ...same }
  }
  if (cloudFeatures === null) {
    return { bots: null, paged: false, cut: false, ...same }
  }
  return cloudFeatures.has('bots.pages' satisfies ConnectorCloudFeature)
    ? { bots, paged: true, cut: false, ...same }
    : { bots: bots.slice(0, maxHelloBots), paged: false, cut: true, ...same }
}

function helloBotPages(said: ConnectorHelloSaid) {
  // Fresh each hello: the cloud takes the staged pages it names.
  return said.paged && said.bots
    ? {
        inventoryId: randomUUID(),
        pages: Math.ceil(said.bots.length / CONNECTOR_CLIENT_LIMITS.maxHelloBots)
      }
    : undefined
}

/** Only beside a whole list. They are no part of `said`: nothing waits for them, and none sends a hello. */
const markNotes = (
  machine: ConnectorMachine,
  { bots, cut }: ConnectorHelloSaid,
  account: string | null
): BotMarkNotes =>
  (bots !== null && !cut && account !== null && machine.botMarks?.said(account)) || {}

/** What this host would have to omit now. Use the same projection for both the rule and byte limits. */
export function omittedTriggers(
  machine: ConnectorMachine,
  features: ReadonlySet<string> | null,
  account: string | null
): ConnectorTrigger[] {
  const said = connectorHelloSaid(machine, features)
  const { body } = connectorHello(
    machine,
    said,
    helloBotPages(said),
    markNotes(machine, said, account)
  )
  return body.triggersTruncated ? said.triggers.slice(body.triggers.length) : []
}

/** Says `said`, after staging a paged hello's bots: the cloud's answer, and whether it left any out. */
export async function sayConnectorHello(
  machine: ConnectorMachine,
  said: ConnectorHelloSaid,
  transport: ConnectorTransport,
  signal: AbortSignal,
  account: string
): Promise<ConnectorResult<{ answer: z.infer<typeof ConnectorHelloAnswer>; trimmed: boolean }>> {
  // Read with the list: a bot deleted while its pages go out is in the next one.
  const notes = markNotes(machine, said, account)
  const botPages = helloBotPages(said)
  if (botPages && said.bots) {
    const { maxHelloBots } = CONNECTOR_CLIENT_LIMITS
    for (let index = 0; index < botPages.pages; index++) {
      const bots = said.bots.slice(index * maxHelloBots, (index + 1) * maxHelloBots)
      const staged = await transport.call(
        CONNECTOR_PATHS.botPages,
        { v: 1, ...botPages, index, bots },
        z.undefined(),
        { method: 'PUT', signal }
      )
      if (!staged.ok) {
        return staged
      }
    }
  }
  const { body, trimmed } = connectorHello(machine, said, botPages, notes)
  const answer = await transport.call(CONNECTOR_PATHS.hello, body, ConnectorHelloAnswer, {
    method: 'PUT',
    signal
  })
  if (answer.ok) {
    machine.botMarks?.heard(account, notes, answer.value)
  }
  return answer.ok ? { ok: true, value: { answer: answer.value, trimmed } } : answer
}

// The signed-in account's name, which teammates see the bots it shares by; an older cloud drops it.
function ownerName(machine: ConnectorMachine): { ownerName?: string } {
  const name = machine.ownerName?.()
  return name ? { ownerName: name } : {}
}

/**
 * The hello body. Inline bots always fit: each is cut to its share of the request cap
 * (connector-places.ts), which leaves room for triggers up to their cap.
 */
export function connectorHello(
  machine: ConnectorMachine,
  said: ConnectorHelloSaid,
  /** For a paged hello: the staged pages it names. */
  botPages?: { inventoryId: string; pages: number },
  notes: BotMarkNotes = {}
): {
  body: Record<string, unknown> & { triggers: ConnectorTrigger[]; triggersTruncated: boolean }
  trimmed: boolean
} {
  const envelope = {
    v: 1,
    contract: CONNECTOR_CONTRACT_VERSION,
    orcaVersion: machine.orcaVersion,
    platform: process.platform,
    runtime: machine.runtime,
    hostName: machine.hostName(),
    ...ownerName(machine),
    ...(said.hostKey ? { hostKey: said.hostKey } : {}),
    // Older clouds require both lists; they stay empty now that only bots start conversations.
    // TODO: drop both once every connector cloud ships the contract without them.
    agents: [],
    projects: [],
    promptKinds: PROMPT_KINDS,
    features: [
      ...FEATURES,
      ...(machine.prEvent ? ['prEvents'] : []),
      ...(said.teamsRead && machine.fileWanted ? [CONNECTOR_FILES_OFFERED_FEATURE] : []),
      ...(said.itemAskCard ? [CONNECTOR_ITEM_ASK_CARD_FEATURE] : []),
      ...(said.sharePhones ? [CONNECTOR_SHARE_PHONES_FEATURE] : []),
      ...(said.teamsRead ? [CONNECTOR_TEAMS_READ_FEATURE] : []),
      ...(said.teams ? [CONNECTOR_TEAMS_ACCESS_REQUESTS_FEATURE] : [])
    ],
    sources: said.teams ? [...SOURCES, 'teams'] : SOURCES,
    ...(botPages ? { botPages } : said.bots ? { bots: said.bots } : {}),
    ...notes
  }
  let bytes = jsonBytes({ ...envelope, triggers: [], triggersTruncated: false })
  const fitting = <T>(entries: readonly T[]): T[] => {
    let count = 0
    for (const entry of entries) {
      // Each entry adds its JSON and a comma.
      if (bytes + jsonBytes(entry) + 1 > CONNECTOR_CLIENT_LIMITS.maxRequestBytes) {
        break
      }
      bytes += jsonBytes(entry) + 1
      count++
    }
    return entries.slice(0, count)
  }
  const triggers = fitting(said.triggers.slice(0, CONNECTOR_CLIENT_LIMITS.maxHelloTriggers))
  // Lets the cloud tell a rule this machine dropped from one that didn't fit.
  const triggersTruncated = triggers.length < said.triggers.length
  return {
    body: { ...envelope, triggers, triggersTruncated },
    trimmed: triggersTruncated || said.cut
  }
}
