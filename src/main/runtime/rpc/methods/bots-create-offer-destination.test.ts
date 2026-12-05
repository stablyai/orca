import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { BotCreateOfferSchema, botCreateOfferOf } from '../../../../shared/bots/bot-proposal'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { BotAgentChoices } from '../../../../shared/rpc-contract/bots-lifecycle-params'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { structuredAgentSessionStatusBlock } from '../../../../shared/agent-session/view/structured-agent-session-status-block'
import {
  createEnvironmentFromPairingOffer,
  getPreferredPairedRuntimeConnection
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironmentFromStore } from '../../../../shared/remote-runtime/host-store/runtime-environment-selection'
import { PAIRING_OFFER_VERSION } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { pairedRuntimeConnectionIdentity } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { storedItemBody } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { runtimeEnvironmentRevisionFailure } from '../../../ipc/runtime-environments/requests/runtime-environment-revision-guard'
import { advanceRuntimeEnvironmentTransportGeneration } from '../../../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { journalRowDeclaresMore } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-row-schema'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentTransport
} from '../../orchestration/federation/environment-transport'
import { defineMethod } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { BOT_AGENT_CHOICES_METHOD } from './bots-agent-choices'
import { BOT_CREATE_OFFER_METHOD } from './bots-create-offer'

const { appendAgentStart } = vi.hoisted(() => ({
  appendAgentStart: vi.fn<StructuredAgentSessionHost['appendAgentStart']>(async () => true)
}))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        getConversation: (id: string) =>
          id === 'asking-chat' ? { location: { workspaceId: 'folder:w1' } } : null
      }
    },
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart
  })
}))

const installationId = '3ab739aa-1359-4fb5-886d-f86ceb2f938f'
const replacementInstallationId = '6501e70c-658e-4e3e-b05b-0f330041d1b6'
const name = 'Design critic'
const purpose = 'Reviews designs.'
const alias = 'Saved server'
const proposer = makeTestBot()
const makePairing = (id: string, now: number) =>
  createEnvironmentFromPairingOffer({
    id,
    name: alias,
    now,
    offer: {
      v: PAIRING_OFFER_VERSION,
      endpoint: 'ws://127.0.0.1:19340',
      deviceToken: `private-device-token-${now}`,
      publicKeyB64: Buffer.alloc(32, now).toString('base64')
    }
  })

function pairedFixture(
  options: {
    old?: boolean
    legacyNameCheck?: boolean
    unavailable?: boolean
    ambiguous?: boolean
    replace?: boolean
    taken?: boolean
    off?: boolean
    unavailableAgent?: boolean
    signedOut?: boolean
    disconnect?: boolean
  } = {}
) {
  const initial = makePairing('saved-id', 1)
  const replacement = makePairing('replacement-id', 2)
  const store = { environments: options.ambiguous ? [initial, replacement] : [initial] }
  const methods: string[] = []
  const destinationRuntime = new OrcaRuntimeService(null)
  vi.spyOn(destinationRuntime.bots, 'enabled').mockReturnValue(!options.off)
  vi.spyOn(destinationRuntime.bots, 'list').mockReturnValue(
    options.taken ? [makeTestBot({ name: name.toUpperCase() })] : []
  )
  const remote = new RpcDispatcher({
    runtime: destinationRuntime,
    methods: [
      defineMethod({
        name: 'status.get',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: () => ({
          capabilities: options.old ? [] : [BOTS_CREATE_RUNTIME_CAPABILITY],
          hostDescriptor: {
            installationId:
              store.environments[0]?.id === initial.id ? installationId : replacementInstallationId
          }
        })
      }),
      options.taken || options.off || options.signedOut
        ? BOT_AGENT_CHOICES_METHOD
        : defineMethod({
            name: 'bots.agentChoices',
            permission: 'workspace',
            share: 'not-shared',
            params: options.legacyNameCheck ? null : BotAgentChoices,
            handler: (params) => ({
              agents: [proposer.agent],
              ...(params?.proposedName !== undefined
                ? {
                    offer: {
                      botsEnabled: true,
                      nameTaken: false,
                      accountReady: true
                    }
                  }
                : {}),
              unavailable: options.unavailableAgent ? { [proposer.agent]: 'not-installed' } : {}
            })
          })
    ]
  })
  const transport: OrchestrationEnvironmentTransport = {
    resolve: (selector) => {
      const saved = resolveEnvironmentFromStore(store, selector)
      const connection = getPreferredPairedRuntimeConnection(saved)
      return {
        environmentId: saved.id,
        name: saved.name,
        pairingRevision: saved.pairingRevision,
        ...pairedOrchestrationPeers(
          connection.hostPublicKeyB64,
          pairedRuntimeConnectionIdentity(connection)
        )
      }
    },
    call: async (selector, method, params, _timeout, _envelope, revision, send) => {
      send?.signal?.throwIfAborted()
      methods.push(method)
      if (options.unavailable) {
        return {
          id: method,
          ok: false,
          error: { code: 'runtime_unavailable', message: 'Server unavailable.' }
        }
      }
      const saved = resolveEnvironmentFromStore(store, selector)
      const failure = runtimeEnvironmentRevisionFailure(saved, revision, method)
      if (failure) {
        return failure
      }
      const response = await remote.dispatch(
        { id: method, authToken: 'fixture', method, params },
        { pairedDeviceId: 'fixture-device', clientKind: 'runtime' }
      )
      if (options.replace && method === 'status.get') {
        store.environments = [{ ...initial, name: 'Renamed server' }, replacement]
      }
      if (options.disconnect && method === 'bots.agentChoices') {
        markRuntimeEnvironmentManuallyDisconnected(saved.id)
        advanceRuntimeEnvironmentTransportGeneration(saved.id)
        clearRuntimeEnvironmentManualDisconnect(saved.id)
      }
      send?.signal?.throwIfAborted()
      return response
    }
  }
  const runtime = new OrcaRuntimeService(null, undefined, {
    orchestrationEnvironmentTransport: transport
  })
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    proposer,
    makeTestBot({ id: 'source-namesake', name, folderWorkspaceId: 'w2' })
  ])
  const dispatcher = new RpcDispatcher({ runtime, methods: [BOT_CREATE_OFFER_METHOD] })
  const offer = (params: Record<string, unknown>, pairedDeviceId?: string) =>
    dispatcher.dispatch(
      {
        id: 'offer',
        authToken: 'fixture',
        method: 'bots.createOffer',
        params: { callerSessionId: 'asking-chat', name, purpose, ...params }
      },
      { pairedDeviceId }
    )
  return { offer, methods }
}

function savedStatus() {
  expect(appendAgentStart).toHaveBeenCalledTimes(1)
  expect(appendAgentStart.mock.calls[0]?.[0]).toEqual({ sessionId: 'asking-chat' })
  const entry = appendAgentStart.mock.calls[0]?.[1]
  const raw = JSON.parse(JSON.stringify(entry && 'body' in entry ? entry.body : entry))
  expect(journalRowDeclaresMore({ kind: 'item', body: raw })).toBe(false)
  const body = storedItemBody.parse(raw)
  if (body.kind !== 'status') {
    throw new Error('Expected a bot offer status row')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the offer writer only emits plain status rows.
  return body as AgentJournalStatusItem
}

beforeEach(() => appendAgentStart.mockClear())
afterEach(() => vi.restoreAllMocks())

describe('a bot offering to create on a paired server', () => {
  it('checks the destination and keeps its stable identity in the asking chat', async () => {
    const { offer, methods } = pairedFixture()
    expect(await offer({ on: alias })).toMatchObject({ ok: true, result: { offered: true } })
    const body = savedStatus()
    expect(body.providerFrame).toMatchObject({
      provider: 'orca',
      kind: 'bot-create-offer:destination.v1',
      payload: { truncated: false }
    })
    const payload = JSON.parse(body.providerFrame?.payload.head ?? '')
    expect(BotCreateOfferSchema.parse(payload)).toMatchObject({
      proposal: { name, purpose, destination: { installationId, label: alias, version: 1 } }
    })
    expect(JSON.stringify(body)).not.toMatch(/private-device-token|saved-id/)
    expect(body).not.toHaveProperty('botCreateOffer')
    expect(body).not.toHaveProperty('botCreateOfferWithAgent')
    expect(structuredAgentSessionStatusBlock(body)).toMatchObject({
      text: expect.stringContaining(alias)
    })
    expect(structuredAgentSessionStatusBlock(body)).not.toHaveProperty('botCreateOffer')
    expect(methods).toEqual(['status.get', 'bots.agentChoices'])
  })

  it.each<[string, Parameters<typeof pairedFixture>[0], string, RegExp]>([
    ['unknown', {}, 'unknown', /unknown environment/i],
    ['ambiguous', { ambiguous: true }, alias, /ambiguous/i],
    ['unavailable', { unavailable: true }, alias, /unavailable/i],
    ['older', { old: true }, alias, /support.*bot creation/i],
    ['missing the name check', { legacyNameCheck: true }, alias, /update Orca/i],
    ['replaced', { replace: true }, alias, /pairing.*changed/i],
    ['disabled', { off: true }, alias, /bots.*turned off/i],
    ['without the agent', { unavailableAgent: true }, alias, /cannot run/i],
    ['signed out', { signedOut: true }, alias, /sign in/i]
  ])(
    'refuses a destination that is %s without appending a local offer',
    async (_label, options, on, message) => {
      const { offer } = pairedFixture(options)
      expect(await offer({ on, name: 'Other bot' })).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(message) }
      })
      expect(appendAgentStart).not.toHaveBeenCalled()
    }
  )

  it('reports destination name collisions without appending', async () => {
    const { offer } = pairedFixture({ taken: true })
    expect(await offer({ on: alias })).toMatchObject({
      ok: true,
      result: { offered: false, message: expect.stringContaining(alias) }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()
  })

  it('refuses an offer when Disconnect retires its in-flight checks, even after Connect', async () => {
    const { offer } = pairedFixture({ disconnect: true })
    expect(await offer({ on: alias })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('was disconnected') }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()
  })

  it('rejects source worktrees and foreign chat claims before contacting the destination', async () => {
    const { offer, methods } = pairedFixture()
    expect(await offer({ on: alias, worktrees: [{ id: 'w1', name: 'Source' }] })).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('--worktree') }
    })
    expect(await offer({ on: alias }, 'other-device')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: "Run this from a bot's chat." }
    })
    expect(methods).toEqual([])
    expect(appendAgentStart).not.toHaveBeenCalled()
  })

  it('keeps the local name check, card and workspace handoff when no destination is named', async () => {
    const { offer, methods } = pairedFixture({ unavailable: true })
    expect(await offer({})).toMatchObject({ ok: true, result: { offered: false } })
    const worktrees = [{ id: 'w1', name: 'Source' }]
    expect(await offer({ name: 'Local proposal', worktrees })).toMatchObject({
      ok: true,
      result: { offered: true }
    })
    expect(botCreateOfferOf(savedStatus())?.proposal).toMatchObject({
      name: 'Local proposal',
      worktrees
    })
    expect(methods).toEqual([])
  })

  it('validates inherited-agent launch on local offers and pins the resolved agent under the launch envelope', async () => {
    const { offer } = pairedFixture()
    expect(
      await offer({
        name: 'Bad effort bot',
        launch: { model: 'gpt-5.5', options: { effort: 'ultra' } }
      })
    ).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: expect.stringMatching(/Agent codex model gpt-5\.5 does not support effort ultra/i)
      }
    })
    expect(appendAgentStart).not.toHaveBeenCalled()

    expect(
      await offer({
        name: 'Sol bot',
        launch: { model: 'gpt-5.6-sol', options: { effort: 'high' } }
      })
    ).toMatchObject({
      ok: true,
      result: { offered: true, message: expect.stringContaining('GPT-5.6 Sol, High effort') }
    })
    const body = savedStatus()
    expect(body).not.toHaveProperty('botCreateOffer')
    expect(body).not.toHaveProperty('botCreateOfferWithAgent')
    expect(botCreateOfferOf(body)?.proposal).toMatchObject({
      name: 'Sol bot',
      agent: proposer.agent,
      launch: { model: 'gpt-5.6-sol', options: { effort: 'high' } }
    })
  })

  it('uses the launch-aware remote frame kind when a remote offer carries launch settings', async () => {
    const { offer } = pairedFixture()
    expect(
      await offer({
        on: alias,
        launch: { model: 'gpt-5.6-sol', options: { effort: 'high' } }
      })
    ).toMatchObject({ ok: true, result: { offered: true } })
    const body = savedStatus()
    expect(body.providerFrame).toMatchObject({
      provider: 'orca',
      kind: 'bot-create-offer:destination-launch.v1',
      payload: { truncated: false }
    })
    const payload = JSON.parse(body.providerFrame?.payload.head ?? '')
    expect(BotCreateOfferSchema.parse(payload).proposal.launch).toEqual({
      model: 'gpt-5.6-sol',
      options: { effort: 'high' }
    })
  })
})
