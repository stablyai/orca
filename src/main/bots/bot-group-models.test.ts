import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { readAgentSessionExecutionOptions } from '../../shared/agent-session/options/protocol/agent-session-execution-options'
import { BotGroupSetModel, type BotGroup } from '../../shared/bots/bot-group'
import { BotGroupMemberSchema } from '../../shared/bots/bot-group-record-schema'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotGroupRuntime } from './bot-group-runtime'
import { keepSessionPicksOnBot } from './bot-session-option-picks'
import { makeTestBot } from './bot.test-fixture'

describe('bot group per-bot model overrides', () => {
  let rig: QueuedMessageTestRig | undefined
  let dbDir: string | undefined
  let db: OrchestrationDb | undefined

  afterEach(async () => {
    vi.useRealTimers()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    db?.close()
    db = undefined
    if (dbDir) {
      rmSync(dbDir, { recursive: true, force: true })
      dbDir = undefined
    }
  })

  async function setupGroup(options?: {
    settings?: Record<string, unknown>
    adrianOptions?: Record<string, string>
    pepeOptions?: Record<string, string>
  }) {
    vi.useFakeTimers()
    vi.setSystemTime(HOST_TEST_NOW)
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    dbDir = mkdtempSync(join(tmpdir(), 'orca-group-models-'))
    db = new OrchestrationDb(join(dbDir, 'orchestration.sqlite'))

    const adrian = makeTestBot({
      id: 'bot-adrian',
      name: 'Adrian',
      agent: 'codex',
      folder: 'adrian',
      folderWorkspaceId: 'fw-adrian',
      launch: { model: 'gpt-5.4' }
    })
    const pepe = makeTestBot({
      id: 'bot-pepe',
      name: 'Pepe',
      agent: 'codex',
      folder: 'pepe',
      folderWorkspaceId: 'fw-pepe'
    })

    const attach = async (
      sessionId: string,
      workspaceId: string,
      seededOptions?: Record<string, string>
    ) => {
      const attached = await rig!.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
          location: { ...HOST_TEST_LOCATION, workspaceId, workspaceKind: 'folder' },
          ...(seededOptions ? { options: seededOptions } : {})
        })
      )
      expect(attached).toMatchObject({ ok: true })
    }
    const adrianSession = 'bot-group-member-adrian'
    const pepeSession = 'bot-group-member-pepe'
    await attach(adrianSession, 'folder:fw-adrian', options?.adrianOptions)
    await attach(pepeSession, 'folder:fw-pepe', options?.pepeOptions)

    const notifyBotGroupsChanged = vi.fn()
    const currentSettings = options?.settings ?? {
      nativeChatSessionOptions: {
        codex: { model: 'gpt-5.3-codex' }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double provides the exact OrcaRuntimeService methods exercised by BotGroupRuntime.models and setModel.
    const runtime = {
      getOrchestrationDb: () => db!,
      ensureStructuredAgentSessionHost: async () => rig!.host,
      requireStore: () => ({
        getSettings: () => currentSettings
      }),
      bots: {
        enabled: () => true,
        assertEnabled: () => {},
        list: () => [adrian, pepe]
      },
      notifyBotGroupsChanged
    } as unknown as OrcaRuntimeService

    const groups = new BotGroupRuntime(runtime)
    const group: BotGroup = {
      id: 'group-1',
      name: 'Engineering',
      hostId: 'local',
      revision: 1,
      folder: 'group-engineering',
      folderWorkspaceId: 'fw-group-1',
      createdAt: 1,
      replyMode: { kind: 'all' },
      members: [
        { botId: adrian.id, sessionId: adrianSession },
        { botId: pepe.id, sessionId: pepeSession }
      ]
    }
    groups.store.put(group)
    return { groups, adrian, pepe, adrianSession, pepeSession, notifyBotGroupsChanged }
  }

  it('sets per-bot model overrides on existing sessions, persists them without bumping revision, and resets to inherited defaults', async () => {
    const { groups, adrian, pepe, adrianSession, pepeSession, notifyBotGroupsChanged } =
      await setupGroup({
        adrianOptions: { model: 'gpt-5.4' },
        pepeOptions: { model: 'gpt-5.3-codex' }
      })

    const initial = await groups.models({ groupId: 'group-1' })
    expect(initial.members).toEqual([
      expect.objectContaining({
        botId: adrian.id,
        overrideModel: null,
        effectiveModel: 'gpt-5.4',
        source: 'bot'
      }),
      expect.objectContaining({
        botId: pepe.id,
        overrideModel: null,
        effectiveModel: 'gpt-5.3-codex',
        source: 'default'
      })
    ])

    // Override Pepe only; Adrian remains untouched and group revision stays 1.
    const setRes = await groups.setModel({
      groupId: 'group-1',
      botId: pepe.id,
      model: 'o3-pro'
    })
    expect(setRes.member.model).toBe('o3-pro')
    expect(setRes.effectiveModel).toBe('o3-pro')
    expect(setRes.source).toBe('group')
    expect(groups.store.get('group-1').revision).toBe(1)
    expect(rig!.store.getRecord(pepeSession)?.options?.model).toBe('o3-pro')
    expect(rig!.store.getRecord(adrianSession)?.options?.model).toBe('gpt-5.4')
    expect(notifyBotGroupsChanged).toHaveBeenCalledWith(['group-1'])

    // Reset Pepe back to inherited default restores the user's chat default on the session.
    const resetRes = await groups.setModel({
      groupId: 'group-1',
      botId: pepe.id,
      model: null
    })
    expect(resetRes.member.model).toBeUndefined()
    expect(resetRes.effectiveModel).toBe('gpt-5.3-codex')
    expect(resetRes.source).toBe('default')
    expect(rig!.store.getRecord(pepeSession)?.options?.model).toBe('gpt-5.3-codex')
  })

  it('clears the saved model key on reset to agent default so later sends remain valid', async () => {
    const { groups, pepe, pepeSession } = await setupGroup({
      settings: {},
      pepeOptions: { model: 'o3-pro', effort: 'high' }
    })

    const resetRes = await groups.setModel({
      groupId: 'group-1',
      botId: pepe.id,
      model: null
    })
    expect(resetRes.member.model).toBeUndefined()
    expect(resetRes.effectiveModel).toBeNull()
    expect(resetRes.source).toBe('agent-default')

    const savedOptions = rig!.store.getRecord(pepeSession)?.options
    expect(savedOptions).toEqual({ effort: 'high' })
    expect(savedOptions && 'model' in savedOptions).toBe(false)
    expect(readAgentSessionExecutionOptions(savedOptions)).toEqual({ effort: 'high' })

    const fence = rig!.store.getRecord(pepeSession)!.lease.runtimeFence
    const body = hostTestMessage('ping')
    const sent = await rig!.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        sessionId: pepeSession,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: fence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: pepeSession,
          fields: { body }
        })
      },
      body
    })
    expect(sent).toMatchObject({ ok: true })
  })

  it('reports agent-default for existing sessions without a saved model even after a user default is configured', async () => {
    const { groups, pepe, pepeSession } = await setupGroup({
      adrianOptions: { model: 'gpt-5.4' }
    })

    const listed = await groups.models({ groupId: 'group-1' })
    const pepeInfo = listed.members.find((member) => member.botId === pepe.id)
    expect(pepeInfo).toMatchObject({
      botId: pepe.id,
      sessionModel: null,
      effectiveModel: null,
      source: 'agent-default'
    })

    // Explicitly resetting applies the newly configured user default to the session.
    const resetRes = await groups.setModel({ groupId: 'group-1', botId: pepe.id, model: null })
    expect(resetRes.effectiveModel).toBe('gpt-5.3-codex')
    expect(resetRes.source).toBe('default')
    expect(rig!.store.getRecord(pepeSession)?.options?.model).toBe('gpt-5.3-codex')
  })

  it('enforces the 256-character execution-option model limit on RPC input and stored members', () => {
    const maxAllowed = 'm'.repeat(256)
    const tooLong = 'm'.repeat(257)

    expect(
      BotGroupSetModel.safeParse({ groupId: 'g-1', botId: 'b-1', model: maxAllowed }).success
    ).toBe(true)
    expect(
      BotGroupSetModel.safeParse({ groupId: 'g-1', botId: 'b-1', model: tooLong }).success
    ).toBe(false)

    expect(
      BotGroupMemberSchema.parse({ botId: 'b-1', sessionId: 's-1', model: maxAllowed }).model
    ).toBe(maxAllowed)
    expect(
      BotGroupMemberSchema.parse({ botId: 'b-1', sessionId: 's-1', model: tooLong }).model
    ).toBeUndefined()
  })

  it('keeps group member session picks from mutating global bot.launch or chat defaults', async () => {
    const update = vi.fn(async () => makeTestBot())
    const handled = await keepSessionPicksOnBot(
      {
        enabled: () => true,
        list: () => [makeTestBot({ id: 'bot-pepe', agent: 'codex' })],
        update
      },
      {
        type: 'apply-picks',
        agent: 'codex',
        sessionId: 'bot-group-member-pepe',
        picks: [{ modelId: 'o3-pro', optionId: 'model', value: 'o3-pro' }]
      }
    )
    expect(handled).toBe(true)
    expect(update).not.toHaveBeenCalled()
  })
})
