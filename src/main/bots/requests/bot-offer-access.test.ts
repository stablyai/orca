import { afterEach, describe, expect, it } from 'vitest'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import {
  botCreateOfferBody,
  botCreateOfferOf,
  proposalCreateParams,
  type BotProposal
} from '#shared/bots/create/bot-proposal'
import { offerAgentUnpicked } from '#shared/bots/create/bot-offer-access'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { BotCreateOfferRequest } from '#shared/rpc-contract/bots-params'
import { storedItemBody } from '../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import {
  assertOfferPermission,
  assertOfferProjectHere,
  resolveOfferProject,
  type BotProjectCatalog
} from './bot-offer-access'

const project = (id: string, displayName: string): Project => ({
  id,
  displayName,
  badgeColor: '#000000',
  sourceRepoIds: [`repo-${id}`],
  createdAt: 1,
  updatedAt: 1
})
const catalog = (projects: Project[], repos: Repo[] = []): BotProjectCatalog => ({
  getProjects: () => projects,
  getRepos: () => repos
})

afterEach(() => setAgentFullAccessPolicy(() => false))

describe('the project a bot’s card asks for', () => {
  const store = catalog([
    project('p1', 'Web'),
    project('p2', 'p1'),
    project('p3', 'API'),
    project('p4', 'api')
  ])

  it('takes an exact id before a project of that name, and the host’s own name for it', () => {
    expect(resolveOfferProject(store, 'p1')).toEqual({ id: 'p1', name: 'Web' })
    expect(resolveOfferProject(store, ' web ')).toEqual({ id: 'p1', name: 'Web' })
  })

  it('refuses a name that fits none or two, and tells two of one name apart', () => {
    expect(() => resolveOfferProject(store, 'Docs')).toThrow(/^No project Docs on this computer/)
    expect(() => resolveOfferProject(store, 'API')).toThrow(/Use the project id: p3, p4\./)
    expect(resolveOfferProject(store, 'p4').name).toBe('api (p4)')
  })

  it('refuses one on another computer without falling through to its namesake, and a gone one at the press', () => {
    const ssh = { path: '/far', displayName: 'far', badgeColor: '#000000', connectionId: 'ssh-1' }
    const remote = catalog(
      [project('far', 'Server'), project('near', 'far')],
      [{ id: 'repo-far', addedAt: 1, ...ssh }]
    )
    expect(() => resolveOfferProject(remote, 'far')).toThrow(/^No project far/)
    expect(() => resolveOfferProject(remote, 'Server')).toThrow(/^No project Server/)
    expect(() => assertOfferProjectHere(remote, 'far')).not.toThrow()
    expect(() => assertOfferProjectHere(remote, 'gone')).toThrow(/no longer on this computer/)
  })
})

describe('the permission a bot’s card asks for', () => {
  it('is refused where the agent would run with another', () => {
    expect(() => assertOfferPermission('codex', 'accept-edits')).toThrow(/It takes: ask, auto/)
    expect(() => assertOfferPermission('pi', 'ask')).toThrow(/never asks for approval/)
    setAgentFullAccessPolicy(() => true)
    expect(() => assertOfferPermission('claude', 'full-access')).toThrow(/can’t run with/)
  })
})

describe('a saved card with a permission or project', () => {
  const plain: BotProposal = { name: 'Critic', purpose: 'Reviews designs.', agent: 'claude' }
  const project = { id: 'p1', name: 'Web' }

  it.each<Partial<BotProposal>>([{ permissionMode: 'ask' }, { project }])(
    'is a card only to builds that keep %o',
    (access) => {
      const offer = { botId: 'b', offerId: 'o', offeredAt: 1, proposal: { ...plain, ...access } }
      const body = botCreateOfferBody(offer, 'Builder')
      // Builds that read these keys drop the field and make the bot on the owner's default, Full access.
      expect('botCreateOffer' in body || 'botCreateOfferWithAgent' in body).toBe(false)
      const stored = storedItemBody.parse(JSON.parse(JSON.stringify(body)))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the storage schema parses exactly the journal body shape.
      expect(botCreateOfferOf(stored as typeof body)?.proposal).toMatchObject(access)
    }
  )

  it('never makes a bot with more than it showed', () => {
    const made = (agent: 'claude' | 'codex', permissionMode: 'ask' | 'accept-edits') =>
      proposalCreateParams({ ...plain, project, permissionMode }, agent, { templatePackages: true })
    expect(made('claude', 'ask')).toMatchObject({ permissionMode: 'ask', projectId: 'p1' })
    expect(made('codex', 'accept-edits').permissionMode).toBe('ask')
  })

  it('waits for the owner’s pick where Edit moved to an agent that would run in another mode', () => {
    expect(offerAgentUnpicked('pi', 'claude', 'ask')).toBe(true)
    expect(offerAgentUnpicked('pi', 'pi', 'ask')).toBe(false)
    expect(offerAgentUnpicked('codex', 'claude', 'inherit')).toBe(true)
  })
})

it('a direct request can’t name a project itself, or send either to another computer', () => {
  const request = { callerSessionId: 's', name: 'Critic', purpose: 'Reviews designs.' }
  const accepts = (extra: object) =>
    BotCreateOfferRequest.safeParse({ ...request, ...extra }).success
  expect(accepts({ project: 'p1', permissionMode: 'ask' })).toBe(true)
  expect(accepts({ project: { id: 'p1', name: 'Harmless' } })).toBe(false)
  expect(accepts({ on: 'Server', project: 'p1' })).toBe(false)
  expect(accepts({ on: 'Server', permissionMode: 'ask' })).toBe(false)
})
