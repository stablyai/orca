// A bot no Linear account is connected for must never work through its owner's Linear unnoticed.
import { mkdtempSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type * as sessionCaller from '../../runtime/rpc/orchestration/callers/orchestration-session-caller'
import {
  askedBy,
  caller,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail,
  WORKER
} from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'

const host = vi.hoisted(() => ({ home: '', unverified: false }))
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof os>()), homedir: () => host.home }))
vi.mock(
  '../chats/bot-session-tabs',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)
vi.mock(
  '../hosts/bot-structured-host',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatSessionMock
)
vi.mock('../../runtime/rpc/orchestration/callers/orchestration-session-caller', async (actual) => ({
  ...(await actual<typeof sessionCaller>()),
  readActingSessionRecord: async () => {
    if (host.unverified) {
      throw new Error('unverified')
    }
  }
}))

const { clearWorkspaceLogin, keepConnectedLinearLogin } =
  await import('../../linear/accounts/linear-login-store')
const { saveLoginEnd } = await import('../../linear/accounts/linear-workspace-registry')
const { clearToken, saveWorkspaceToken } = await import('../../linear/accounts/linear-token-store')
const { getLegacyViewerPath, LEGACY_WORKSPACE_ID } =
  await import('../../linear/accounts/linear-credential-paths')
const { resetLegacyViewerCache } = await import('../../linear/accounts/linear-legacy-viewer-store')
const { getStatus } = await import('../../linear/accounts/linear-account-client')
const { insertStartingDispatchContextRow } =
  await import('../../runtime/orchestration/db/dispatch-row-writer')
const { structuredWorkerProcessIncarnation } =
  await import('../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation')
const { runWithActiveRpcCaller } = await import('../../runtime/rpc/callers/active-call')
const { inBotsLinearWorkspace, underLinearOwnName } = await import('./bot-linear-own-name')
const { setMainHttpClient } = await import('../../network/http-client')
const { LINEAR_METHODS } = await import('../../runtime/rpc/methods/integrations/linear/linear')
const { LINEAR_AGENT_ACCESS_METHODS } =
  await import('../../runtime/rpc/methods/integrations/linear/linear-agent-access')
const { refusingOwnNameBots } =
  await import('../../runtime/rpc/methods/integrations/linear/linear-own-name-methods')

const harness = createOrchestrationRpcHarness()
const ACME = { workspaceId: 'org-1', workspaceName: 'Acme' }
let mail: ReturnType<typeof setupBotMail>
let features: Set<string> | null
let onTeam: boolean
let canAnswer: boolean
const asked = vi.fn()

beforeEach(() => {
  host.home = mkdtempSync(join(tmpdir(), 'linear-own-name-'))
  host.unverified = false
  features = new Set(['bots.ownName'])
  onTeam = false
  canAnswer = true
  asked.mockReset()
  asked.mockResolvedValue({ ok: true, value: { ok: true, result: { teams: [] } } })
  mail = setupBotMail(harness)
  Object.assign(mail.bots[0], { linearWorkspaces: [ACME] })
  const { bots } = mail.runtime.parts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls below read only these of the cloud.
  const cloud = {
    cloudFeatures: () => features,
    awaitsFirstAnswer: () => features === null && canAnswer,
    status: () => 'ok',
    call: asked
  } as never
  vi.spyOn(bots, 'getConnectorCloud').mockReturnValue(cloud)
  vi.spyOn(bots.records.shareRoles, 'onTeam').mockImplementation(() => onTeam)
})

afterEach(async () => {
  vi.useRealTimers()
  await clearToken()
  harness.cleanup()
  rmSync(host.home, { recursive: true, force: true })
})

const signIn = (workspace = { id: ACME.workspaceId, name: 'Acme', urlKey: 'acme' }) =>
  keepConnectedLinearLogin(
    { accessToken: 'a', refreshToken: 'r', expiresAt: 4_000_000_000_000, clientId: 'c' },
    { identity: { userId: 'u1', name: 'Maya', handle: 'maya' }, workspace }
  )

/** What a command run in `chat` uses, and whom the cloud hears it is for. */
async function usedBy(
  chat: string | undefined,
  signal?: AbortSignal,
  named: () => object = () => ({}),
  terminal?: OrchestrationCompatibilityEvidence
): Promise<unknown> {
  const used = await runWithActiveRpcCaller(
    { kind: 'local-cli' },
    () =>
      underLinearOwnName<unknown>(
        { runtime: mail.runtime, signal, orchestrationCompatibilityEvidence: terminal },
        named,
        (own) => own.ask({ op: 'teams' }, z.object({ teams: z.array(z.string()) })),
        async () => "the computer's Linear"
      ),
    chat
  )
  return asked.mock.calls.length > 0 ? asked.mock.lastCall?.[1] : used
}

const turnBy = (chat: string, body: Record<string, unknown>) => {
  const turn = { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
  journals[chat] = [message('u1', body), message('t1', turn)]
}

function startWorker(id = 'ctx_guide'): string {
  const { db } = mail
  const { orcaSessionId } = caller(RANGER_THREAD)
  const run = db.runs.createRun({
    objective: 'Ranger run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: orcaSessionId
  })
  insertStartingDispatchContextRow(db.db, {
    id,
    runId: run.id,
    taskId: db.tasks.createTask({ runId: run.id, spec: 'read the guide' }).id,
    contractVersion: 1,
    launchTokenHash: null,
    depth: 1,
    priorFailures: 0,
    creatorOrcaSessionId: orcaSessionId
  })
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET status = 'dispatched', assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?"
    )
    .run(WORKER, structuredWorkerProcessIncarnation(WORKER), id)
  return id
}

it("uses the owner's Linear only for their own bot, and only while it is signed in", async () => {
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  await signIn()
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
  onTeam = true
  expect(await usedBy(RANGER_CHAT)).toMatchObject({
    workspaceId: 'org-1',
    turnFor: 'someone_else',
    conversation: { source: 'slack' }
  })
  // Ended by Linear, nobody signed out: named, with nothing in its place.
  onTeam = false
  asked.mockClear()
  await clearWorkspaceLogin(ACME.workspaceId)
  await saveLoginEnd(ACME.workspaceId, true)
  await expect(usedBy(RANGER_CHAT)).rejects.toThrow('The Linear sign-in of Maya stopped working')
  expect(asked).not.toHaveBeenCalled()
})

it("never takes the owner's sign-in to a workspace the bot isn't linked to, unless it is named", async () => {
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  await signIn({ id: 'org-2', name: 'Globex', urlKey: 'globex' })
  for (const named of [{ workspaceId: 'org-2' }, { urlKey: 'globex' }, { workspaceId: 'all' }]) {
    expect(await usedBy(RANGER_CHAT, undefined, () => named)).toBe("the computer's Linear")
  }
  expect(await usedBy(RANGER_CHAT)).toMatchObject({ workspaceId: 'org-1' })
  asked.mockClear()
  await signIn()
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
})

it('works where it was woken, whichever other workspace of its own the owner is signed in to', async () => {
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  const initech = { workspaceId: 'org-3', workspaceName: 'Initech' }
  Object.assign(mail.bots[0]!, { linearWorkspaces: [ACME, initech] })
  await signIn()
  await clearWorkspaceLogin(ACME.workspaceId)
  await saveLoginEnd(ACME.workspaceId, true)
  await signIn({ id: 'org-3', name: 'Initech', urlKey: 'initech' })
  // Woken in neither: the one that works, also after one that stopped.
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
  const seam = mail.runtime.parts.bots.getExternalConversationSeam()
  const key = { source: 'linear', externalId: 'org-1:session-1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the reply target is read.
  const inAcme = { ...seam, replyTarget: () => ({ key, turnId: 1 }) } as never
  vi.spyOn(mail.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(inAcme)
  await expect(usedBy(RANGER_CHAT)).rejects.toThrow('stopped working')
  await saveLoginEnd(ACME.workspaceId, null)
  expect(await usedBy(RANGER_CHAT)).toMatchObject({ workspaceId: 'org-1' })
})

it("holds its workers to the same while their task is open, and leaves a person's chat alone", async () => {
  await signIn()
  onTeam = true
  expect(await usedBy(WORKER)).toBe("the computer's Linear")
  const task = startWorker()
  // Whom it works for isn't on record here, so it is nobody the cloud may take for the owner.
  expect(await usedBy(WORKER)).toMatchObject({ workspaceId: 'org-1', turnFor: 'someone_else' })
  const actsFor = (...people: object[]) =>
    mail.db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify(people), task)
  actsFor({ kind: 'owner' })
  expect(await usedBy(WORKER)).toMatchObject({ turnFor: 'owner' })
  // The owner asked, in a chat that is held to somebody who may only ask.
  actsFor({ kind: 'owner' }, { kind: 'person', source: 'slack', userId: 'U_DANA', role: 'member' })
  expect(await usedBy(WORKER)).toMatchObject({ turnFor: 'someone_else' })
  // A teammate with full access gets what the owner gets.
  const { shareRoles } = mail.runtime.parts.bots.records
  const access = vi.spyOn(shareRoles, 'accessOf').mockReturnValue('full')
  actsFor({ kind: 'person', source: 'orca', userId: 'acct_lee', role: 'member' })
  expect(await usedBy(WORKER)).toMatchObject({ turnFor: 'owner' })
  access.mockRestore()
  expect(await usedBy(WORKER)).toMatchObject({ turnFor: 'someone_else' })
  actsFor({ kind: 'owner' }, { kind: 'unknown' })
  expect(await usedBy(WORKER)).toMatchObject({ turnFor: 'someone_else' })
  asked.mockClear()
  mail.db.dispatchCompletion.completeDispatch(task)
  expect(await usedBy(WORKER)).toBe("the computer's Linear")
})

it('refuses a chat Orca cannot verify, and changes nothing while it is off', async () => {
  await signIn()
  onTeam = true
  host.unverified = true
  await expect(usedBy(RANGER_CHAT)).rejects.toThrow('unverified')
  features = new Set()
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
  // Switched off in between: the cloud says so itself.
  features = new Set(['bots.ownName'])
  host.unverified = false
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  asked.mockImplementation(async () => {
    asked.mockClear()
    return { ok: false, status: 404, error: 'bot_own_name_off' }
  })
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
})

it("waits for the cloud's first answer before a team's bot would use its owner's Linear", async () => {
  await signIn()
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  features = null
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
  onTeam = true
  await expect(usedBy(RANGER_CHAT, AbortSignal.abort())).rejects.toThrow("hasn't answered")
  setTimeout(() => {
    features = new Set(['bots.ownName'])
  }, 300)
  expect(await usedBy(RANGER_CHAT)).toMatchObject({ workspaceId: 'org-1' })
  asked.mockClear()
  // No answer will come, and it may become known only during the wait.
  features = null
  setTimeout(() => {
    canAnswer = false
  }, 300)
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
  expect(await usedBy(RANGER_CHAT)).toBe("the computer's Linear")
})

it('takes nobody named in an app this computer serves itself for the owner', async () => {
  onTeam = true
  journals[RANGER_CHAT] = []
  const seam = mail.runtime.parts.bots.getExternalConversationSeam()
  const key = { source: 'telegram', externalId: 'tg:1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the reply target is read.
  const inTelegram = { ...seam, replyTarget: () => ({ key, turnId: 1 }) } as never
  vi.spyOn(mail.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(inTelegram)
  expect(await usedBy(RANGER_CHAT)).toMatchObject({ turnFor: 'someone_else' })
})

it("names a stopped sign-in for an issue's address the bot's record doesn't say", async () => {
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  const address = () => ({ urlKey: 'acme' })
  expect(await usedBy(RANGER_CHAT, undefined, address)).toMatchObject({ workspaceId: 'org-1' })
  asked.mockClear()
  await signIn()
  expect(await usedBy(RANGER_CHAT, undefined, address)).toBe("the computer's Linear")
  await clearWorkspaceLogin(ACME.workspaceId)
  await saveLoginEnd(ACME.workspaceId, true)
  await expect(usedBy(RANGER_CHAT, undefined, address)).rejects.toThrow('stopped working')
  expect(asked).not.toHaveBeenCalled()
})

it('holds a worker in a plain terminal to the same, by its newest task alone', async () => {
  await signIn()
  onTeam = true
  const terminal = { terminalHandle: 'term_guide' }
  const pane = { paneKey: 'tab-1:11111111-1111-4111-8111-111111111111' }
  const { records, orchestration } = mail.runtime.parts
  const running = vi.spyOn(records, 'getTerminalProcessIncarnation').mockReturnValue('pty:1')
  const inTerminal = (named?: () => object, host?: object) =>
    usedBy(undefined, undefined, named, { ...terminal, ...host })
  const close = (id: string) => mail.db.dispatchCompletion.completeDispatch(id)
  const handTask = (id: string) => {
    startWorker(id)
    mail.db.db
      .prepare(
        "UPDATE dispatch_contexts SET assignee_orca_session_id = NULL, process_incarnation = 'pty:1', assignee_handle = ?, assignee_pane_key = ? WHERE id = ?"
      )
      .run(terminal.terminalHandle, pane.paneKey, id)
  }
  expect(await inTerminal()).toBe("the computer's Linear")
  handTask('ctx_older')
  expect(await inTerminal()).toMatchObject({ workspaceId: 'org-1', turnFor: 'someone_else' })
  asked.mockClear()
  // A terminal over SSH or in WSL isn't this computer's, whatever it is called.
  const ssh = { kind: 'ssh', targetId: 's', connectionIncarnation: 'c', attachmentId: 'a' }
  expect(await inTerminal(undefined, { host: ssh })).toBe("the computer's Linear")
  // Nor is a process started in the same pane since.
  vi.spyOn(records, 'getTerminalHandleForPaneKey').mockReturnValue('term_reminted')
  expect(await inTerminal(undefined, pane)).toMatchObject({ workspaceId: 'org-1' })
  asked.mockClear()
  running.mockReturnValue('pty:2')
  expect(await inTerminal(undefined, pane)).toBe("the computer's Linear")
  running.mockReturnValue('pty:1')
  // Nothing of it is looked up before the cloud has said that the name is on.
  const lookup = vi.spyOn(orchestration, 'getExistingOrchestrationDbForReceipts')
  for (const said of [null, new Set<string>()]) {
    features = said
    expect(await inTerminal()).toBe("the computer's Linear")
  }
  expect(lookup).not.toHaveBeenCalled()
  features = new Set(['bots.ownName'])
  handTask('ctx_newer')
  const endedMeanwhile = () => {
    close('ctx_newer')
    return {}
  }
  await expect(inTerminal(endedMeanwhile)).rejects.toThrow('has ended or changed')
  // The older task is still open, but the terminal is its person's again.
  expect(await inTerminal()).toBe("the computer's Linear")
  expect(asked).not.toHaveBeenCalled()
})

const ISSUE = {
  id: 'i1',
  identifier: 'ENG-1',
  title: 'Fix login',
  url: 'https://linear.app/acme/issue/ENG-1',
  updatedAt: '2027-01-01T00:00:00.000Z',
  state: { id: 's1', name: 'Todo', type: 'unstarted' },
  team: { id: 't1', key: 'ENG', name: 'Engineering' },
  labels: []
}

/** Runs one Linear command in the bot's chat; `sent`: what reached Linear with the computer's sign-in. */
async function command(name: string, params: object, chat = RANGER_CHAT) {
  const sent = vi.fn(async () => new Response('{}', { status: 500 }))
  setMainHttpClient({ fetch: sent, proxySession: () => null })
  const method = refusingOwnNameBots([...LINEAR_METHODS, ...LINEAR_AGENT_ACCESS_METHODS]).find(
    (one) => one.name === name
  )
  const outcome = await runWithActiveRpcCaller(
    { kind: 'local-cli' },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: find() widens the params each case gives.
    async () => method?.handler(params as never, { runtime: mail.runtime } as never),
    chat
  ).then(
    () => ({ outcome: 'done' }),
    (error: { code?: string; data?: object }) => ({
      outcome: error.code ?? String(error),
      ...(error.data ? { data: error.data } : {})
    })
  )
  setMainHttpClient(null)
  const works = asked.mock.calls.map(([, body]) => body.do.op)
  asked.mockClear()
  return { ...outcome, works, sent: sent.mock.calls.length }
}

it("changes nothing in Linear through the owner's sign-in, whatever a team's bot runs", async () => {
  await signIn()
  onTeam = true
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  const comment = { id: 'c1', url: `${ISSUE.url}#c1` }
  const result = { issue: ISSUE, before: ISSUE, comment }
  asked.mockResolvedValue({ ok: true, value: { ok: true, result } })
  const own: [string, object, string][] = [
    ['linear.issueAddComment', { input: 'ENG-1', body: 'Done.' }, 'comment'],
    ['linear.issueCreate', { teamInput: 'ENG', title: 'Fix login' }, 'create'],
    ['linear.issueSetState', { input: 'ENG-1', to: 'Done' }, 'set'],
    ['linear.issueUpdateTask', { input: 'ENG-1', operation: 'assignee', assigneeId: null }, 'set']
  ]
  for (const [name, params, op] of own) {
    expect({ name, ...(await command(name, params)) }).toEqual({
      name,
      outcome: 'done',
      works: [op],
      sent: 0
    })
  }
  const answers = new Set([
    ...own.map(([name]) => name),
    'linear.issueContext',
    'linear.agentSearchIssues',
    'linear.mcpListIssues',
    'linear.agentTeamList',
    'linear.resolveCurrentIssue'
  ])
  for (const { name } of [...LINEAR_METHODS, ...LINEAR_AGENT_ACCESS_METHODS]) {
    if (!answers.has(name)) {
      expect({ name, ...(await command(name, {})) }).toEqual({
        name,
        outcome: 'linear_permission_denied',
        works: [],
        sent: 0
      })
    }
  }
})

it('sends no change to an issue of another workspace, and no lost one twice', async () => {
  onTeam = true
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  asked.mockResolvedValue({ ok: true, value: { ok: true, result: { issue: ISSUE } } })
  const input = 'https://linear.app/other/issue/ENG-1'
  // The bot's record doesn't say the workspace's address, so the issue is read, and only read.
  expect(await command('linear.issueSetState', { input, to: 'Done' })).toMatchObject({
    outcome: 'linear_invalid_workspace',
    works: ['issue']
  })
  // The answer got lost, and then the cloud had it off: the owner's sign-in makes no second one.
  await signIn()
  const writeId = '7f0c1f7e-3c52-4a53-9d5e-0c5f3a1b2c3d'
  const lost = { ok: false, status: null, error: null }
  const unclear = { ok: true, value: { ok: false, refusal: 'unconfirmed', message: 'Read it.' } }
  const unreadable = { ok: true, value: { ok: true, result: {} } }
  const changes: [string, object, string, object][] = [
    ['linear.issueAddComment', { input: 'ENG-1', body: 'Done.', writeId }, 'comment', { writeId }],
    ['linear.issueCreate', { teamInput: 'ENG', title: 'Fix', writeId }, 'create', { writeId }],
    ['linear.issueSetState', { input: 'ENG-1', to: 'Done' }, 'set', { issueIdentifier: 'ENG-1' }]
  ]
  for (const [name, params, op, data] of changes) {
    for (const first of [lost, unclear, unreadable]) {
      asked.mockResolvedValue({ ok: false, status: 404, error: 'bot_own_name_off' })
      asked.mockResolvedValueOnce(first)
      expect(await command(name, params)).toMatchObject({
        outcome: 'linear_write_unconfirmed',
        works: [op],
        sent: 0,
        data: { workspaceId: 'org-1', ...data }
      })
      asked.mockReset()
    }
  }
})

it("says in Linear who a worker's comment is for, and never to try a lasting refusal again", async () => {
  onTeam = true
  const dana = { kind: 'person', source: 'slack', userId: 'U_DANA', name: 'Dana', role: 'member' }
  mail.db.db
    .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
    .run(JSON.stringify([dana]), startWorker())
  const comment = { id: 'c1', url: `${ISSUE.url}#c1` }
  const bodies: string[] = []
  asked.mockImplementation(async (_path, { do: work }) => {
    bodies.push(work.body)
    return { ok: true, value: { ok: true, result: { issue: ISSUE, comment } } }
  })
  const params = { input: 'ENG-1', body: 'Done.' }
  expect(await command('linear.issueAddComment', params, WORKER)).toMatchObject({ outcome: 'done' })
  expect(bodies).toEqual(['Done.\n\nasked by Dana via Ranger'])
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  for (const [status, error] of [
    [400, 'invalid_request'],
    [426, 'client_too_old'],
    [404, 'unknown_bot']
  ]) {
    asked.mockResolvedValue({ ok: false, status, error })
    const { outcome } = await command('linear.issueSetState', { input: 'ENG-1', to: 'Done' })
    expect(outcome).toBe(error === 'unknown_bot' ? 'bot_not_in_cloud' : 'linear_permission_denied')
  }
  const create = { teamInput: 'ENG', title: 'Fix', assignee: 'me' }
  expect(await command('linear.issueCreate', create)).toMatchObject({
    outcome: 'linear_permission_denied',
    works: []
  })
  // Labels without a word on what to do with them are not added.
  const labels = { input: 'ENG-1', operation: 'labels', labels: ['bug'] }
  expect(await command('linear.issueUpdateTask', labels)).toMatchObject({
    outcome: 'linear_permission_denied',
    works: []
  })
})

it("makes a sub-issue under the bot's own name, and says so when the cloud can't yet", async () => {
  onTeam = true
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  const parent = { id: 'i0', identifier: 'ENG-9' }
  const bodies: object[] = []
  asked.mockImplementation(async (_path, { do: work }) => {
    bodies.push(work)
    return { ok: true, value: { ok: true, result: { issue: ISSUE, parent } } }
  })
  const params = { title: 'Add a test', parentInput: 'ENG-9' }
  expect(await command('linear.issueCreate', params)).toMatchObject({ outcome: 'done', sent: 0 })
  expect(bodies).toEqual([
    {
      op: 'create_sub_issue',
      parent: 'ENG-9',
      title: 'Add a test',
      writeId: expect.any(String)
    }
  ])
  // An older cloud refuses the whole command, so no top-level issue is made in its place.
  asked.mockResolvedValue({ ok: false, status: 400, error: 'invalid_request' })
  expect(await command('linear.issueCreate', params)).toMatchObject({
    outcome: 'linear_permission_denied',
    works: ['create_sub_issue'],
    sent: 0
  })
  // A lost answer: the retry keeps its id.
  asked.mockResolvedValue({ ok: false, status: null, error: null })
  expect(await command('linear.issueCreate', params)).toMatchObject({
    outcome: 'linear_write_unconfirmed',
    data: { writeId: expect.any(String) }
  })
})

it('begins no change late, and answers before the command line gives up', async () => {
  onTeam = true
  turnBy(RANGER_CHAT, askedBy('U_DANA', 'Dana'))
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  // An address the bot's record doesn't say has the issue read first.
  const params = { input: ISSUE.url, body: 'Done.' }
  let readMs = 40_000
  asked.mockImplementation((_path, { do: work }) => {
    if (work.op === 'issue') {
      vi.advanceTimersByTime(readMs)
      return Promise.resolve({ ok: true, value: { ok: true, result: { issue: ISSUE } } })
    }
    setImmediate(() => vi.advanceTimersByTime(74_000 - readMs))
    return new Promise(() => {})
  })
  expect(await command('linear.issueAddComment', params)).toMatchObject({
    outcome: 'linear_timeout',
    works: ['issue']
  })
  readMs = 20_000
  expect(await command('linear.issueAddComment', params)).toMatchObject({
    outcome: 'linear_write_unconfirmed',
    works: ['issue', 'comment'],
    data: { writeId: expect.any(String) }
  })
})

// Else a question in one workspace is answered with what stands in another.
it('reads where the bot was woken, not in the workspace its owner has selected', async () => {
  const other = { workspaceId: 'org-3', workspaceName: 'Initech' }
  const signInTo = (id: string) =>
    keepConnectedLinearLogin(
      { accessToken: id, refreshToken: 'r', expiresAt: 4_000_000_000_000, clientId: 'c' },
      {
        identity: { userId: 'u1', name: 'Maya', handle: 'maya' },
        workspace: { id, name: id, urlKey: id }
      }
    )
  const readsIn = async (workspaceId?: string, chat?: string) =>
    (
      await runWithActiveRpcCaller(
        { kind: 'local-cli' },
        () => inBotsLinearWorkspace({ runtime: mail.runtime, signal: undefined }, { workspaceId }),
        chat ?? RANGER_CHAT
      )
    ).workspaceId
  features = new Set()
  await signInTo(other.workspaceId)
  expect(await readsIn()).toBeUndefined()
  await signInTo(ACME.workspaceId)
  expect(await readsIn()).toBe('org-1')
  // An old key of the same organization may be somebody else's: it never comes before her own sign-in.
  await writeFile(
    getLegacyViewerPath(),
    JSON.stringify({ displayName: 'Old', organizationName: 'Acme', organizationId: 'org-1' })
  )
  await saveWorkspaceToken(LEGACY_WORKSPACE_ID, 'old-key')
  resetLegacyViewerCache()
  expect((await getStatus()).workspaces?.[0]).toMatchObject({
    id: LEGACY_WORKSPACE_ID,
    organizationId: 'org-1'
  })
  expect(await readsIn()).toBe('org-1')
  await saveLoginEnd(ACME.workspaceId, true)
  await clearWorkspaceLogin(ACME.workspaceId)
  expect(await readsIn()).toBeUndefined()
  await signInTo(ACME.workspaceId)
  expect(await readsIn('org-3')).toBe('org-3')
  expect(await readsIn('all')).toBe('all')
  expect(await readsIn(undefined, WORKER)).toBeUndefined()

  Object.assign(mail.bots[0]!, { linearWorkspaces: [other, ACME] })
  expect(await readsIn()).toBeUndefined()
  const seam = mail.runtime.parts.bots.getExternalConversationSeam()
  const key = { source: 'linear', externalId: 'org-1:session-1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the reply target is read.
  const inAcme = { ...seam, replyTarget: () => ({ key, turnId: 1 }) } as never
  vi.spyOn(mail.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(inAcme)
  expect(await readsIn()).toBe('org-1')
})
