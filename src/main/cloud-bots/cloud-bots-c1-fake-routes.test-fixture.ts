// The C1 fake's routes (DESIGN 5.1), answered from the wire's example payloads.
import { CLOUD_BOTS_WIRE_FIXTURES } from '../../shared/cloud-bots/cloud-bots-wire-fixtures'
import {
  BOT,
  CONV,
  RUN,
  T0,
  TURN,
  EVENT,
  USER_A,
  bot as sampleBot,
  holder,
  me,
  review,
  runSummary
} from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

import { c1FakeRunRoutes } from './cloud-bots-c1-fake-run-routes.test-fixture'

export type Json = Record<string, unknown>

type Handler = (match: RegExpMatchArray, body: Json, url: URL) => Response
export type C1FakeRoute = [string, RegExp, Handler]

export type C1FakeContext = {
  answer: (status: number, body: unknown) => Response
  error: (status: number, code: string, message: string) => Response
  /** A mutation answered once per requestId. */
  idempotent: (key: string, body: Json, run: () => { status: number; body: unknown }) => Response
  bots: Map<string, Json>
  approval: Json
}

export const sample = (name: string): Json => {
  const value = CLOUD_BOTS_WIRE_FIXTURES[name]?.[0]
  if (!value) {
    throw new Error(`no wire fixture for ${name}`)
  }
  return structuredClone(value) as Json
}

export function c1FakeRoutes(ctx: C1FakeContext): C1FakeRoute[] {
  const { answer, error, idempotent, bots, approval } = ctx
  let botCounter = 0
  const getBot = (botId: string): Json | Response =>
    bots.get(botId) ?? error(404, 'not_found', 'No such bot.')
  return [
    ...c1FakeRunRoutes(ctx),
    [
      'GET',
      /^\/v1\/cloud-bots$/,
      () => answer(200, { bots: [...bots.values()].map((b) => ({ ...b, me })) })
    ],
    [
      'POST',
      /^\/v1\/cloud-bots$/,
      (_m, body) =>
        idempotent('create', body, () => {
          const name = String(body.name)
          if ([...bots.values()].some((b) => b.name === name)) {
            return { status: 409, body: { error: { code: 'bot_name_taken', message: 'Taken.' } } }
          }
          botCounter += 1
          const botId = `cb_${String(botCounter).padStart(24, 'f')}`
          const bot = { ...sampleBot, botId, name, state: 'draft', activePolicyRev: 1 }
          bots.set(botId, bot)
          return { status: 201, body: { bot, policyRev: 1, review } }
        })
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/repo-options$/,
      () =>
        answer(200, {
          repos: [
            {
              githubRepoId: 4242,
              fullName: 'acme/payments',
              installationId: 77,
              defaultBranch: 'main',
              environments: [
                {
                  environmentId: 'env_abc',
                  name: 'Payments',
                  activeBuildId: 'build_1',
                  machineSize: 'standard',
                  hasSecrets: false
                }
              ]
            }
          ]
        })
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/needs-you$/,
      () =>
        answer(200, {
          items: [
            {
              kind: 'review',
              botId: BOT,
              runId: RUN,
              title: 'Review',
              createdAt: T0,
              approval,
              actions: ['approve', 'reject']
            }
          ]
        })
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/conversations\/(cbc_[0-9a-f]{24})\/messages$/,
      (_m, body) =>
        idempotent('message', body, () => ({
          status: 202,
          body: {
            turnId: null,
            receipt: { eventId: EVENT, receivedAt: T0, disposition: 'accepted' }
          }
        }))
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/conversations\/(cbc_[0-9a-f]{24})\/events$/,
      (_m, _b, url) =>
        answer(200, {
          events: [],
          next: Number(url.searchParams.get('after') ?? 0),
          run: runSummary
        })
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})$/,
      (m) => {
        const bot = getBot(m[1])
        return bot instanceof Response ? bot : answer(200, { ...sample('GetBotResponse'), bot })
      }
    ],
    [
      'PATCH',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})$/,
      (m, body) => {
        const bot = getBot(m[1])
        if (bot instanceof Response) {
          return bot
        }
        if (body.expectedPolicyRev !== bot.activePolicyRev) {
          return error(409, 'policy_rev_conflict', 'Someone else changed this bot.')
        }
        return idempotent(`patch ${m[1]}`, body, () => {
          const next = {
            ...bot,
            ...(body.state ? { state: body.state } : {}),
            ...(body.name ? { name: body.name } : {}),
            activePolicyRev: Number(bot.activePolicyRev) + (body.policy ? 1 : 0)
          }
          bots.set(m[1], next)
          return { status: 200, body: { bot: next, policyRev: next.activePolicyRev, review } }
        })
      }
    ],
    [
      'DELETE',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})$/,
      (m, body) =>
        idempotent(`delete ${m[1]}`, body, () => {
          bots.delete(m[1])
          return { status: 200, body: { deleted: true } }
        })
    ],
    [
      'PUT',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/agent-login$/,
      (m, body) =>
        idempotent(`agent-login ${m[1]}`, body, () => ({
          status: 200,
          body: { holder: { ...holder, agent: body.agent } }
        }))
    ],
    [
      'DELETE',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/agent-login$/,
      (m, body) =>
        idempotent(`withdraw ${m[1]}`, body, () => ({ status: 200, body: { withdrawn: true } }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/agent-login\/designate$/,
      (_m, body) =>
        idempotent('designate', body, () => ({
          status: 200,
          body: {
            invitation: {
              userId: body.userId,
              name: 'Riley Reviewer',
              agent: body.agent,
              invitedByUserId: USER_A,
              invitedAt: T0
            }
          }
        }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/setup-checks$/,
      (_m, body) =>
        idempotent('setup-checks', body, () => ({ status: 202, body: { checkId: 'chk_1' } }))
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/setup-checks\/([A-Za-z0-9_-]+)$/,
      () => answer(200, sample('GetSetupChecksResponse'))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/(cb_[0-9a-f]{24})\/conversations$/,
      (_m, body) =>
        idempotent('conversation', body, () => ({
          status: 202,
          body: {
            conversationId: CONV,
            runId: RUN,
            turnId: TURN,
            receipt: { eventId: EVENT, receivedAt: T0, disposition: 'accepted' }
          }
        }))
    ]
  ]
}
