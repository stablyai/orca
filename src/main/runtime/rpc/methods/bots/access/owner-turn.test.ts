import { describe, expect, it } from 'vitest'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import { turnAskedByOwner } from './owner-turn'

const share = (accountId: string, state: object) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  email: `${accountId}@example.invalid`,
  addedAt: 1,
  ...state
})
const SHARED = { shares: [share('sam', { acceptedAt: 2 }), share('ann', { declinedAt: 2 })] }
const person = (source: 'orca' | 'slack', userId: string): BotRequestAsker => ({
  kind: 'person',
  source,
  userId,
  workspaceId: null,
  role: source === 'slack' ? 'member' : null
})
const turn = (extra: Partial<BotActingTurn>): BotActingTurn => ({
  rootItemId: 'm1',
  askers: [{ kind: 'owner' }],
  askedBy: [],
  request: null,
  actingOnRequestId: null,
  requestIds: [],
  wokenAt: null,
  ...extra
})
const SAM = { askers: [person('orca', 'sam')], typedByAnother: true as const }

describe('who may change how a bot works by asking it', () => {
  it.each<[string, Partial<BotActingTurn>, boolean]>([
    ['the owner', {}, true],
    ['a teammate it is shared with', SAM, true],
    ['a teammate whose share ended', { askers: [person('orca', 'gone')] }, false],
    ['a teammate who declined', { askers: [person('orca', 'ann')] }, false],
    ['a teammate beside someone Orca cannot name', { ...SAM, typedByUnnamed: true }, false],
    ['someone in Slack', { askers: [person('slack', 'U1')] }, false],
    ['an automation', { automationRun: true }, false],
    ["a teammate's automation", { ...SAM, automationRun: true }, false],
    ["an agent's command line", { sentByAgentCli: true }, false],
    ['a bot request', { requestIds: ['msg1'] }, false],
    ["a worker's report", { readBack: true }, false],
    ['nobody', { rootItemId: null }, false]
  ])('%s', (_who, extra, may) => {
    expect(turnAskedByOwner(turn(extra), SHARED)).toBe(may)
  })

  it('keeps the default for all bots the owner’s', () => {
    expect(turnAskedByOwner(turn(SAM), null)).toBe(false)
  })
})
