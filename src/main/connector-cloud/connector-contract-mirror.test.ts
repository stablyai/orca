import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { JOURNAL_CONNECTOR_REPLY_OUTCOMES } from '#shared/agent-session/journal/journal-connector-reply'
import { BOT_MASCOT_IDS } from '#shared/bot-avatar'
import { SHARED_BOT_HELD_STATES } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { BOT_MAX_SHARES } from '#shared/bots/sharing/bot-team-shares'
import { CONNECTOR_ACTIONS_PATH } from '#shared/connector-action-contract'
import { CONNECTOR_CLOUD_FEATURES } from '#shared/connector-cloud-features'
import { BOT_TEAMS_STATES } from '#shared/connector-bot-teams-contract'
import { MAX_REMOVED_SESSIONS } from '#shared/connectors/connector-computer-contract'
import { CONNECTOR_PROMPT_LIMITS } from '#shared/connector-prompt-contract'
import { MAX_HELD_MESSAGE_CHARS } from '#shared/connectors/connector-share-contract'
import { CONNECTOR_MAX_WORK_LINKS } from '#shared/connectors/connector-work-link-contract'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-client-limits'
import { CONNECTOR_TRIP_SOURCES } from '#shared/connectors/connector-return-link-url'
import {
  CONNECTOR_LONG_ANSWER_BYTES,
  CONNECTOR_TURN_ACTIVITY_LIMITS
} from '#shared/connectors/connector-turn-activity-contract'

type Constant = { file: string; value: unknown }

const CLOUD = 'cloud/packages/connector-contract/src'
const APP = ['src/shared', 'src/shared/connectors']

// By path: the desktop type check doesn't cover these files.
const load = vi.hoisted(
  () =>
    (file: string): Promise<Record<string, unknown>> =>
      import(/* @vite-ignore */ new URL(`../../../${file}`, import.meta.url).href)
)
// Only the cloud's own packages install this one; the desktop reads its source.
vi.mock('@orca-cloud/push-contract', () => load('cloud/packages/push-contract/src/index.ts'))

/** Apart on purpose: what only one side has, as entries of the list or `key: value` of the object. */
const MEANT_TO_DIFFER: Record<string, { why: string; onlyCloud: string[]; onlyApp: string[] }> = {
  CONNECTOR_ACTION_VERBS: {
    why: "the app's ConnectorActionVerb type adds it: it answers the run's own conversation, never a ref",
    onlyCloud: ['reply'],
    onlyApp: []
  },
  CONNECTOR_PATHS: {
    why: 'the app keeps this route as CONNECTOR_ACTIONS_PATH, beside its verbs',
    onlyCloud: [`actions: ${CONNECTOR_ACTIONS_PATH}`],
    onlyApp: []
  },
  CONNECTOR_CONNECT_SOURCES: {
    why: "Teams connects from a bot's setup, not by a sign-in of its own (CONNECTOR_TRIP_SOURCES has it)",
    onlyCloud: ['teams'],
    onlyApp: []
  },
  CONNECTOR_CLOUD_FEATURES: {
    why: 'the contract names webhooks in a constant of its own and the rest nowhere; the app uses one only when a cloud lists it',
    onlyCloud: [],
    onlyApp: [
      'webhooks',
      'set',
      'create',
      'triggers.ci_finished',
      'triggers.releases',
      'triggers.project',
      'slack.mirror'
    ]
  }
}

// The app's list of this name is every chat app it knows, with those it reaches without a cloud.
const NOT_A_COPY = 'CONNECTOR_SOURCES'

// A name that leaves either side must leave here too; a new one is compared without being listed.
const COMPARED = `
ACCESS_REQUEST_TOKEN_PATTERN CHAT_GONE_REFUSAL CONNECTOR_ACTION_VERBS
CONNECTOR_ANSWER_TEXT_FEATURE CONNECTOR_ASKER_PLACE_KINDS CONNECTOR_AUDIENCE_EVENTS_VERSION
CONNECTOR_CLOUD_BOT_SHARES_FEATURE CONNECTOR_CLOUD_FEATURES CONNECTOR_CLOUD_LONG_ANSWERS_FEATURE
CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE
CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE CONNECTOR_CLOUD_REPLY_CARD_FEATURE
CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE
CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE CONNECTOR_CLOUD_TEAMS_FEATURE
CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE
CONNECTOR_CONNECT_CODE_PATTERN CONNECTOR_CONNECT_LOOPBACK_PATH CONNECTOR_CONNECT_SOURCES
CONNECTOR_CONTRACT_VERSION CONNECTOR_FAILURE_CATEGORIES CONNECTOR_FEATURES
CONNECTOR_ITEM_ASK_CARD_FEATURE CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE CONNECTOR_ITEM_ASK_LIMITS
CONNECTOR_ITEM_ASK_SYNC_STATUSES CONNECTOR_ITEM_ASK_TERMINAL_REASONS CONNECTOR_LINK_SOURCES
CONNECTOR_PATHS CONNECTOR_PRIORITIES CONNECTOR_REPLIES_OUTBOX_FEATURE
CONNECTOR_REPLIES_PAUSED_FEATURE CONNECTOR_REPLIES_STOP_COVERED_FEATURE
CONNECTOR_REPLY_CHOICE_MAX_CHARS CONNECTOR_REPLY_MAX_CHOICES CONNECTOR_REPLY_MAX_FILES
CONNECTOR_RESUME_FEATURE CONNECTOR_SHARE_NAMES_FEATURE CONNECTOR_SHARE_PHONES_FEATURE
DISCORD_MEMBER_PATTERN DISCORD_SNOWFLAKE_PATTERN DISCORD_WORKSPACE
GITHUB_ID_PATTERN GITHUB_LOGIN_PATTERN NOT_FAILED_REFUSAL SLACK_CARD_BLOCK_TYPES SLACK_CARD_LIMITS
SLACK_CARD_SERIES_CHART_KINDS TEAMS_ID_PATTERN WEBHOOK_ADAPTERS WEBHOOK_CALL_ID_PATTERN
WEBHOOK_CALL_STATES WEBHOOK_FILTER_LIMITS WEBHOOK_HOOK_ID_PATTERN WEBHOOK_NOTICE_CONDITIONS
WEBHOOK_RUN_CAPS WEBHOOK_WHERE_OPS
`
  .trim()
  .split(/\s+/)

const isPlain = (value: unknown): boolean =>
  value instanceof RegExp ||
  (value !== null && typeof value === 'object'
    ? (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype) &&
      Object.values(value).every(isPlain)
    : value !== undefined && typeof value !== 'function')

/** The plain constants each file declares (not those it re-exports): no schemas, no functions. */
async function constantsOf(folders: string[], isCopy: RegExp): Promise<Map<string, Constant[]>> {
  const found = new Map<string, Constant[]>()
  const root = resolve(import.meta.dirname, '../../..')
  for (const folder of folders) {
    for (const name of readdirSync(resolve(root, folder))) {
      if (!isCopy.test(name) || name.endsWith('.test.ts')) {
        continue
      }
      const file = `${folder}/${name}`
      const source = readFileSync(resolve(root, file), 'utf8')
      for (const [key, value] of Object.entries(await load(file))) {
        if (isPlain(value) && new RegExp(`^(export )?const ${key}\\b`, 'm').test(source)) {
          found.set(key, [...(found.get(key) ?? []), { file, value }])
        }
      }
    }
  }
  return found
}

const entriesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map(String)
    : Object.entries(value ?? {}).map(([key, entry]) => `${key}: ${entry}`)

describe('the connector contract and the copies of it in src/shared', () => {
  it('hold the same constants', async () => {
    const cloud = await constantsOf([CLOUD], /\.ts$/)
    const app = await constantsOf(APP, /^(connector|external-conversation-link).*\.ts$/)
    const shared = [...cloud.keys()].filter((name) => app.has(name) && name !== NOT_A_COPY)
    expect(shared, 'a constant was renamed or removed on one side').toEqual(
      expect.arrayContaining(COMPARED)
    )
    for (const name of shared) {
      for (const theirs of cloud.get(name)!) {
        for (const ours of app.get(name)!) {
          const change = `${name}: change ${ours.file} and ${theirs.file} together`
          const meant = MEANT_TO_DIFFER[name]
          if (!meant) {
            expect(ours.value, change).toEqual(theirs.value)
            continue
          }
          const [inCloud, inApp] = [entriesOf(theirs.value), entriesOf(ours.value)]
          expect(
            {
              onlyCloud: inCloud.filter((entry) => !inApp.includes(entry)),
              onlyApp: inApp.filter((entry) => !inCloud.includes(entry))
            },
            `${change}, or MEANT_TO_DIFFER here (${meant.why})`
          ).toEqual({ onlyCloud: meant.onlyCloud, onlyApp: meant.onlyApp })
        }
      }
    }
  })

  it('hold the same limits', async () => {
    const limits = (await load(`${CLOUD}/connector-limits.ts`)).CONNECTOR_LIMITS
    const {
      // The contract has this one without a name, in its hello schema.
      maxBotMemberIdLength: _unnamed,
      // The cloud takes more first: one that takes 8 refuses the whole hello of an app sending 9.
      maxBotWorkspaces: appPlaces,
      ...clientLimits
    } = CONNECTOR_CLIENT_LIMITS
    expect(limits).toMatchObject({ maxBotWorkspaces: 24 })
    expect(appPlaces).toBeLessThanOrEqual(24)
    const copies: Record<string, Record<string, number>> = {
      'connectors/connector-client-limits.ts': clientLimits,
      'connectors/connector-turn-activity-contract.ts': {
        ...CONNECTOR_TURN_ACTIVITY_LIMITS,
        maxLongAnswerBytes: CONNECTOR_LONG_ANSWER_BYTES
      },
      'connector-prompt-contract.ts': {
        maxPromptTextBytes: CONNECTOR_PROMPT_LIMITS.maxTextBytes,
        maxPromptWokenByChars: CONNECTOR_PROMPT_LIMITS.maxWokenByChars,
        maxPromptAnsweredWithChars: CONNECTOR_PROMPT_LIMITS.maxAnsweredWithChars
      },
      'connector-work-link-contract.ts': { maxWorkLinks: CONNECTOR_MAX_WORK_LINKS },
      'connector-share-contract.ts': { maxHeldMessageChars: MAX_HELD_MESSAGE_CHARS },
      'connector-computer-contract.ts': { maxRemovedPhoneSessions: MAX_REMOVED_SESSIONS },
      'bots/sharing/bot-team-shares.ts': { maxBotShares: BOT_MAX_SHARES }
    }
    for (const [file, ours] of Object.entries(copies)) {
      const change = `change src/shared/${file} and ${CLOUD}/connector-limits.ts together`
      expect(limits, change).toMatchObject(ours)
    }
  })

  it.each([
    [
      'CONNECTOR_TRIP_SOURCES in connectors/connector-return-link-url.ts',
      CONNECTOR_TRIP_SOURCES,
      'connect-messages.ts',
      'CONNECTOR_CONNECT_SOURCES'
    ],
    [
      'JOURNAL_CONNECTOR_REPLY_OUTCOMES in agent-session/journal/journal-connector-reply.ts',
      JOURNAL_CONNECTOR_REPLY_OUTCOMES,
      'event-messages.ts',
      'CONNECTOR_REPLY_OUTCOMES'
    ],
    [
      'BOT_TEAMS_STATES in connector-bot-teams-contract.ts',
      BOT_TEAMS_STATES,
      'teams-messages.ts',
      'CONNECTOR_BOT_TEAMS_STATES'
    ],
    [
      'BOT_MASCOT_IDS in bot-avatar.ts',
      BOT_MASCOT_IDS,
      'slack-bot-messages.ts',
      'CONNECTOR_BOT_MASCOT_IDS'
    ],
    [
      'SHARED_BOT_HELD_STATES in bots/shared-with-me/shared-bot-hosts.ts',
      SHARED_BOT_HELD_STATES,
      'share-messages.ts',
      'SHARE_HELD_STATES'
    ],
    [
      'webhooks entry of CONNECTOR_CLOUD_FEATURES in connector-cloud-features.ts',
      CONNECTOR_CLOUD_FEATURES.find((feature) => feature === 'webhooks'),
      'hello-messages.ts',
      'CONNECTOR_CLOUD_WEBHOOKS_FEATURE'
    ]
  ])("%s is the contract's under another name", async (ours, value, file, name) => {
    const change = `change src/shared's ${ours} and ${name} in ${CLOUD}/${file} together`
    expect(value, change).toEqual((await load(`${CLOUD}/${file}`))[name])
  })
})
