import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { memberMayNotRun } from '#shared/bots/sharing/member-refused-commands'
import {
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV,
  type OrchestrationCompatibilityEvidence
} from '#shared/orchestration/orchestration-compatibility-evidence'
import { OrchestrationRequestEvidence } from '../../../../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import {
  BotLessonsApprove,
  BotLessonsDecline,
  BotLessonsGet,
  BotLessonsList,
  BotLessonsPropose,
  BotLessonsUpdate,
  BotLessonsWithdraw
} from '#shared/rpc-contract/bots-lessons-params'
import { BotSharedLessonError } from '../../../../../bots/lessons/bot-shared-lesson-error'
import {
  BotSharedLessonStore,
  BotSharedLessons
} from '../../../../../bots/lessons/bot-shared-lesson-store'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import {
  handleBotsLessonsApprove,
  handleBotsLessonsDecline,
  handleBotsLessonsGet,
  handleBotsLessonsList,
  handleBotsLessonsPropose,
  handleBotsLessonsUpdate,
  handleBotsLessonsWithdraw
} from './bots-lessons'
import type { BotLessonsRpcContext } from './lessons-caller'

const SESSION_A = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_B = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const LOOK_A = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const TIDY_A = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')

async function createRpcTestRig() {
  const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-rpc-'))
  const filePath = join(tempDir, 'bot-shared-lessons.json')
  const bots = [
    makeTestBot({ id: 'bot-a', name: 'Alpha', folder: 'bot-a', folderWorkspaceId: 'folder-bot-a' }),
    makeTestBot({ id: 'bot-b', name: 'Beta', folder: 'bot-b', folderWorkspaceId: 'folder-bot-b' }),
    makeTestBot({ id: 'bot-c', name: 'Gamma', folder: 'bot-c', folderWorkspaceId: 'folder-bot-c' })
  ]
  const botTokens = new Map<string, string>([
    ['tok-a', 'bot-a'],
    ['tok-b', 'bot-b'],
    ['tok-c', 'bot-c']
  ])
  const sessionBots = new Map<string, string>([
    [SESSION_A, 'bot-a'],
    [SESSION_B, 'bot-b'],
    // Look around runs inside the bot's home workspace, so botOfSession also resolves the bot.
    [LOOK_A, 'bot-a']
  ])
  const lookSessions = new Map<string, string>([[LOOK_A, 'bot-a']])
  const tidyUpSessions = new Map<string, string>([[TIDY_A, 'bot-a']])
  let activeAgentTerminal = false

  const botLessons = new BotSharedLessons({
    store: new BotSharedLessonStore(() => filePath),
    bots: () => bots,
    changed: () => undefined
  })

  const runtime: BotLessonsRpcContext['runtime'] = {
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => undefined,
          list: () => bots
        },
        lookAround: {
          botOfLook: (sessionId: string) => lookSessions.get(sessionId) ?? null,
          botOfTidyUp: (sessionId: string) => tidyUpSessions.get(sessionId) ?? null
        },
        botLessons
      },
      records: {
        getTerminalHandleForPaneKey: () => null,
        teammateOfTerminalHandle: () => null
      },
      orchestration: {
        getOrchestrationDb: () => ({
          dispatchLookup: {
            getActiveDispatchForTerminal: () => undefined
          }
        })
      },
      agents: {
        isTerminalRunningAgent: async () => activeAgentTerminal
      }
    }
  }

  function makeContext(
    overrides: Partial<{
      caller: RpcCallerIdentity | undefined
      pairedDeviceId: string
      callerScope: RpcCallerScope
      plugin: { key: string; name: string }
      sessionId: OrcaSessionId
      terminalHandle: string
      evidence: OrchestrationCompatibilityEvidence
    }> = {}
  ): BotLessonsRpcContext {
    return {
      runtime,
      caller: 'caller' in overrides ? overrides.caller : DESKTOP_RPC_CALLER,
      pairedDeviceId: overrides.pairedDeviceId,
      callerScope: overrides.callerScope,
      plugin: overrides.plugin,
      orchestrationCaller: overrides.sessionId
        ? {
            sessionId: overrides.sessionId,
            orcaSessionId: overrides.sessionId,
            address: formatOrcaSessionAddress(overrides.sessionId),
            terminalHandle: null,
            paneKey: null,
            workspaceId: 'folder:folder-bot-a'
          }
        : undefined,
      orchestrationCompatibilityEvidence:
        'evidence' in overrides
          ? overrides.evidence
          : overrides.terminalHandle
            ? { terminalHandle: overrides.terminalHandle }
            : overrides.sessionId
              ? { agentSessionId: overrides.sessionId }
              : undefined,
      botTokenRelay: {
        botOf: (token: string) => botTokens.get(token) ?? null
      },
      botOfSessionId: (sessionId: string) => {
        const botId = sessionBots.get(sessionId)
        return botId ? (bots.find((entry) => entry.id === botId) ?? null) : null
      }
    }
  }

  return {
    botLessons,
    makeContext,
    propose: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsPropose(BotLessonsPropose.parse(raw), ctx),
    list: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsList(BotLessonsList.parse(raw), ctx),
    get: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsGet(BotLessonsGet.parse(raw), ctx),
    approve: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsApprove(BotLessonsApprove.parse(raw), ctx),
    decline: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsDecline(BotLessonsDecline.parse(raw), ctx),
    update: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsUpdate(BotLessonsUpdate.parse(raw), ctx),
    withdraw: (raw: unknown, ctx: BotLessonsRpcContext) =>
      handleBotsLessonsWithdraw(BotLessonsWithdraw.parse(raw), ctx),
    setActiveAgentTerminal: (value: boolean) => {
      activeAgentTerminal = value
    },
    cleanup: () => rm(tempDir, { recursive: true, force: true })
  }
}

describe('bots.lessons.* RPC authorization and fail-closed isolation', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('binds bot proposals to caller identity, rejects sourceBotId spoofing, and blocks bots from owner mutations', async () => {
    const rig = await createRpcTestRig()
    cleanups.push(() => rig.cleanup())

    const botACtx = rig.makeContext({
      caller: LOCAL_CLI_RPC_CALLER,
      sessionId: SESSION_A
    })
    const botBCtx = rig.makeContext({
      caller: LOCAL_CLI_RPC_CALLER,
      sessionId: SESSION_B
    })

    const proposed = await rig.propose(
      {
        title: 'Check rate limit headers',
        whenToUse: 'Retrying external API calls',
        body: 'Respect Retry-After before retrying.',
        targetBotIds: ['bot-b'],
        botToken: 'tok-a'
      },
      botACtx
    )

    expect(proposed.lesson.status).toBe('pending')
    expect(proposed.lesson.provenance.sourceBotId).toBe('bot-a')

    // Bot A cannot spoof sourceBotId as bot-b.
    await expect(
      rig.propose(
        {
          title: 'Spoofed',
          whenToUse: 'Testing',
          body: 'Should fail',
          sourceBotId: 'bot-b',
          botToken: 'tok-a'
        },
        botACtx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Bot B cannot see the pending lesson in list or get.
    const listedByB = await rig.list({ status: 'pending', botToken: 'tok-b' }, botBCtx)
    expect(listedByB.lessons).toEqual([])

    await expect(
      rig.get({ lessonId: proposed.lesson.id, botToken: 'tok-b' }, botBCtx)
    ).rejects.toMatchObject({ code: 'not_found' })

    // Bot A cannot self-approve, decline, update, or withdraw.
    await expect(
      rig.approve(
        { lessonId: proposed.lesson.id, targetBotIds: ['bot-a'], botToken: 'tok-a' },
        botACtx
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      rig.decline({ lessonId: proposed.lesson.id, botToken: 'tok-a' }, botACtx)
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      rig.update({ lessonId: proposed.lesson.id, title: 'Hijacked', botToken: 'tok-a' }, botACtx)
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      rig.withdraw({ lessonId: proposed.lesson.id, botToken: 'tok-a' }, botACtx)
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('scopes bot reads strictly to approved lessons assigned to that bot and hides withdrawn lessons immediately', async () => {
    const rig = await createRpcTestRig()
    cleanups.push(() => rig.cleanup())

    const ownerCtx = rig.makeContext({ caller: DESKTOP_RPC_CALLER })
    const botACtx = rig.makeContext({
      caller: LOCAL_CLI_RPC_CALLER,
      sessionId: SESSION_A
    })
    const botBCtx = rig.makeContext({
      caller: LOCAL_CLI_RPC_CALLER,
      sessionId: SESSION_B
    })
    const botCCtx = rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER })

    const proposed = await rig.propose(
      {
        title: 'Use UTC dates in audit logs',
        whenToUse: 'Formatting timestamps in audit logs',
        body: 'Always format timestamps in ISO-8601 UTC.',
        botToken: 'tok-a'
      },
      botACtx
    )

    // Owner approves only for bot-b.
    await rig.approve({ lessonId: proposed.lesson.id, targetBotIds: ['bot-b'] }, ownerCtx)

    // Bot B sees it; Bot C does not (even when trying targetBotId: 'bot-b').
    const listedB = await rig.list({ botToken: 'tok-b' }, botBCtx)
    expect(listedB.lessons.map((entry) => entry.id)).toEqual([proposed.lesson.id])

    const fetchedB = await rig.get({ lessonId: proposed.lesson.id, botToken: 'tok-b' }, botBCtx)
    expect(fetchedB.lesson.body).toContain('ISO-8601 UTC')

    const listedC = await rig.list({ targetBotId: 'bot-b', botToken: 'tok-c' }, botCCtx)
    expect(listedC.lessons).toEqual([])

    await expect(
      rig.get({ lessonId: proposed.lesson.id, botToken: 'tok-c' }, botCCtx)
    ).rejects.toMatchObject({ code: 'not_found' })

    // Owner withdraws -> Bot B immediately loses access.
    await rig.withdraw({ lessonId: proposed.lesson.id }, ownerCtx)

    expect((await rig.list({ botToken: 'tok-b' }, botBCtx)).lessons).toEqual([])
    await expect(
      rig.get({ lessonId: proposed.lesson.id, botToken: 'tok-b' }, botBCtx)
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('rejects paired devices, teammates, plugins, ended tokens, mismatched tokens, look-around writes, and agent terminals fail-closed', async () => {
    const rig = await createRpcTestRig()
    cleanups.push(() => rig.cleanup())

    const ownerCtx = rig.makeContext({ caller: DESKTOP_RPC_CALLER })
    const created = await rig.propose(
      {
        title: 'Owner drafted lesson',
        whenToUse: 'Reviewing PRs',
        body: 'Check error handling.',
        sourceBotId: 'bot-a'
      },
      ownerCtx
    )

    // Paired device rejected.
    await expect(
      rig.list(
        {},
        rig.makeContext({
          caller: { kind: 'paired-device', deviceId: 'dev-1' },
          pairedDeviceId: 'dev-1'
        })
      )
    ).rejects.toBeInstanceOf(BotSharedLessonError)

    // Teammate scope rejected.
    await expect(
      rig.approve(
        { lessonId: created.lesson.id, targetBotIds: ['bot-a'] },
        rig.makeContext({
          caller: DESKTOP_RPC_CALLER,
          callerScope: {
            kind: 'bot-share',
            botId: 'bot-a',
            accountId: 'teammate-1'
          }
        })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Plugin caller rejected.
    await expect(
      rig.list(
        {},
        rig.makeContext({
          caller: DESKTOP_RPC_CALLER,
          plugin: { key: 'plug', name: 'Plugin' }
        })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Unestablished caller rejected.
    await expect(rig.list({}, rig.makeContext({ caller: undefined }))).rejects.toMatchObject({
      code: 'forbidden'
    })

    // Ended bot token rejected.
    await expect(
      rig.list({ botToken: 'tok-expired' }, rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER }))
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Mismatched botToken vs session rejected.
    await expect(
      rig.list(
        { botToken: 'tok-b' },
        rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, sessionId: SESSION_A })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Look around run cannot propose, and Tidy-up run cannot read.
    await expect(
      rig.propose(
        { title: 'Look', whenToUse: 'Look', body: 'Look' },
        rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, sessionId: LOOK_A })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      rig.list({}, rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, sessionId: TIDY_A }))
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Terminal running an agent cannot act as owner.
    rig.setActiveAgentTerminal(true)
    await expect(
      rig.approve(
        { lessonId: created.lesson.id, targetBotIds: ['bot-a'] },
        rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, terminalHandle: 'term_1' })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Owner's own clean terminal (no agent running) CAN approve.
    rig.setActiveAgentTerminal(false)
    const approved = await rig.approve(
      { lessonId: created.lesson.id, targetBotIds: ['bot-a'] },
      rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, terminalHandle: 'term_1' })
    )
    expect(approved.lesson.status).toBe('approved')
  })

  it('allows only read-only lesson commands during team Member turns', () => {
    expect(memberMayNotRun('bots.lessons.list')).toBe(false)
    expect(memberMayNotRun('bots.lessons.get')).toBe(false)
    expect(memberMayNotRun('bots.lessons.propose')).toBe(true)
    expect(memberMayNotRun('bots.lessons.approve')).toBe(true)
    expect(memberMayNotRun('bots.lessons.decline')).toBe(true)
    expect(memberMayNotRun('bots.lessons.update')).toBe(true)
    expect(memberMayNotRun('bots.lessons.withdraw')).toBe(true)
  })

  it('refuses owner mutations from a terminal agent or WSL shell using the real CLI compatibility envelope', async () => {
    const rig = await createRpcTestRig()
    cleanups.push(() => rig.cleanup())

    const ownerCtx = rig.makeContext({ caller: DESKTOP_RPC_CALLER })
    const created = await rig.propose(
      {
        title: 'Owner-only approval check',
        whenToUse: 'Reviewing approvals',
        body: 'Verify terminal agent cannot approve.',
        sourceBotId: 'bot-a'
      },
      ownerCtx
    )

    rig.setActiveAgentTerminal(true)
    const terminalAgentEnvelope = new OrchestrationRequestEvidence({
      ORCA_TERMINAL_HANDLE: 'term-agent-1',
      ORCA_PANE_KEY: 'tab:pane-1'
    }).envelopeFor('bots.lessons.approve', {
      remote: false,
      mutation: true,
      requestId: undefined
    })

    await expect(
      rig.approve(
        { lessonId: created.lesson.id, targetBotIds: ['bot-a'] },
        rig.makeContext({
          caller: LOCAL_CLI_RPC_CALLER,
          evidence: terminalAgentEnvelope.orchestrationCompatibilityEvidence
        })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })

    rig.setActiveAgentTerminal(false)
    const wslEnvelope = new OrchestrationRequestEvidence({
      [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
      [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
      [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
    }).envelopeFor('bots.lessons.approve', {
      remote: false,
      mutation: true,
      requestId: undefined
    })

    await expect(
      rig.approve(
        { lessonId: created.lesson.id, targetBotIds: ['bot-a'] },
        rig.makeContext({
          caller: LOCAL_CLI_RPC_CALLER,
          evidence: wslEnvelope.orchestrationCompatibilityEvidence
        })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rejects look-around proposals even when botOfSession resolves the bot home, while allowing read-only list and get', async () => {
    const rig = await createRpcTestRig()
    cleanups.push(() => rig.cleanup())

    const ownerCtx = rig.makeContext({ caller: DESKTOP_RPC_CALLER })
    const created = await rig.propose(
      {
        title: 'Look around readable lesson',
        whenToUse: 'Checking inbox items',
        body: 'Summarize urgent items first.',
        sourceBotId: 'bot-a'
      },
      ownerCtx
    )
    await rig.approve({ lessonId: created.lesson.id, targetBotIds: ['bot-a'] }, ownerCtx)

    const lookCtx = rig.makeContext({ caller: LOCAL_CLI_RPC_CALLER, sessionId: LOOK_A })

    await expect(
      rig.propose({ title: 'Blocked', whenToUse: 'Blocked', body: 'Blocked' }, lookCtx)
    ).rejects.toMatchObject({ code: 'forbidden' })

    const listed = await rig.list({}, lookCtx)
    expect(listed.lessons.map((entry) => entry.id)).toEqual([created.lesson.id])

    const fetched = await rig.get({ lessonId: created.lesson.id }, lookCtx)
    expect(fetched.lesson.body).toBe('Summarize urgent items first.')
  })
})
