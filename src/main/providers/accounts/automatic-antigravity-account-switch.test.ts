import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { credential } from '../../antigravity/native-account-test-fixtures'
import { antigravityOAuthGrant } from '../../antigravity/native-account-usage-schema'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { createAntigravityFileCredentialBackend } from '../../antigravity/native-file-credentials'
import { AntigravityAccountService } from '../../antigravity/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault
} from '../../antigravity/native-account-store'
import { readStoredAntigravityQuotaEvidence } from '../../antigravity/antigravity-quota-evidence'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import {
  switchAntigravityAfterLimit,
  type HostAutomaticAccountSwitchRequest
} from './automatic-antigravity-account-switch'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import { AcpScriptedAgent } from '../../acp/process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../../acp/process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../../acp/session/acp-structured-session-adapter'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { readAgyConversationBackend } from '../../antigravity/agy-conversation-backend'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

const RESET = NOW + 60_000
const MODEL = 'gemini-3.5-flash-high'
const FENCE = 1
const SOURCE = credential('a', 1)
const DESTINATION = credential('b', 2)
const THIRD = credential('c', 3)
const TARGET = { runtime: 'host', wslDistro: null } as const
const exchangeSupported =
  process.platform === 'linux' &&
  (await runProcess({ program: '/usr/bin/mv', args: ['--help'], timeoutMs: 2_000 })
    .then(
      ({ code, stdout }) =>
        code === 0 && stdout.includes('--exchange') && stdout.includes('--no-copy')
    )
    .catch(() => false))
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-agy-automatic-'))
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  vi.stubEnv('SSH_CONNECTION', 'test-file-store')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it.runIf(exchangeSupported)(
  'retains an external login published after the final compare and refuses another automatic write',
  async () => {
    const path = join(root, 'token')
    const foreign = join(root, 'external')
    const kept = join(`${path}.orca-swap`, 'token')
    const backend = createAntigravityFileCredentialBackend(path)
    await writeFile(path, SOURCE, { mode: 0o600 })
    await writeFile(foreign, THIRD, { mode: 0o600 })
    await expect(
      backend.write(DESTINATION, SOURCE, () => renameSync(foreign, path))
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(DESTINATION)
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
    const publish = vi.fn()
    await expect(backend.write(SOURCE, DESTINATION, publish)).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
  }
)

function account(id: string, credentials: string, remainingFraction: number, updatedAt = NOW) {
  const quota = { pool: 'gemini-weekly', remainingFraction, resetsAt: RESET } as const
  const email = `${id}@example.invalid`
  const reading: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    error: null,
    session: null,
    weekly: null,
    updatedAt,
    usageMetadata: {
      antigravityQuota: quota,
      account: { id, email },
      readingAccount: { ...TARGET, accountId: id }
    }
  }
  return {
    id,
    email,
    subject: id,
    credentials,
    authMethod: 'consumer',
    createdAt: NOW,
    updatedAt,
    usage: [
      {
        target: TARGET,
        rateLimits: reading,
        quotaEvidence: {
          ...quota,
          accountId: id,
          grant: antigravityOAuthGrant(parseAntigravityNativeCredential(credentials))!
        }
      }
    ]
  }
}

async function fixture(
  options: {
    stale?: boolean
    unknown?: boolean
    failReadback?: boolean
    locked?: boolean
    exchangeUnavailable?: boolean
  } = {}
) {
  const home = antigravityHostAccountHome(root)
  const directory = join(root, '.gemini', 'antigravity-cli')
  const path = join(directory, 'antigravity-oauth-token')
  const source = account('a', SOURCE, 0)
  const destination = account(
    'b',
    DESTINATION,
    0.001,
    options.stale ? NOW - STALE_THRESHOLD_MS - 1 : NOW
  )
  const third = account('c', THIRD, 0)
  if (options.unknown) {
    destination.usage.length = 0
  }
  let vault: AntigravityAccountVault = {
    selectedAccountId: 'a',
    accounts: [source, destination, third]
  }
  let settings = getDefaultSettings(root)
  settings.experimentalAccountSwitching = true
  let enabled = true
  let current = true
  let reading = source.usage[0].rateLimits
  let nativeWritten = false
  let preflights = 0
  const moves: string[] = []
  const unverified: (string | null)[] = []
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      vault = structuredClone(next)
    }
  }
  const backend = createAntigravityFileCredentialBackend(path)
  const reopen = () =>
    new AntigravityAccountService(
      store,
      {
        ...backend,
        ...(options.exchangeUnavailable ? { automaticSelection: async () => false } : {}),
        read: options.locked
          ? async () => {
              throw new Error('locked')
            }
          : backend.read,
        write: async (contents, expected, beforeWrite) => {
          await backend.write(contents, expected, beforeWrite)
          nativeWritten = true
          if (options.failReadback) {
            throw new Error('native readback failed')
          }
        }
      },
      () => NOW,
      undefined,
      undefined,
      () => settings.experimentalAccountSwitching === true
    )
  let service = reopen()
  const transcriptDir = (id: string) => join(directory, 'brain', id, '.system_generated', 'logs')
  const cuts = ['one', 'two'].map((id, index) => {
    const record = agentSessionRecordFixture({
      sessionId: id,
      provider: 'antigravity',
      accountHome: home,
      launchedAccount: { accountHome: home, accountId: 'a', fence: FENCE },
      providerHandleChain: [
        {
          linkId: id,
          origin: 'created',
          mintedAtFence: FENCE,
          observedAt: NOW,
          handle: {
            agent: 'antigravity',
            transport: 'acp',
            nativeId: id,
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL })
          }
        }
      ]
    })
    return {
      id,
      record,
      home,
      cut: { chain: 0, turnItemId: id, fence: FENCE, turnEndedAt: NOW - 2 + index, resetsAt: RESET }
    }
  })
  for (const { id } of cuts) {
    await mkdir(transcriptDir(id), { recursive: true })
    await writeFile(join(transcriptDir(id), 'transcript.jsonl'), '{}\n')
  }
  await writeFile(path, SOURCE, { mode: 0o600 })
  const historyPath = join(root, 'history.json')
  const request: HostAutomaticAccountSwitchRequest = {
    provider: 'antigravity',
    hostId: cuts[0].record.location.executionHostId,
    cuts,
    isCurrent: () => current,
    agyQuotaLaunch: () => ({ fence: FENCE, modelId: MODEL, hostCredential: true }),
    commitAtCut: async (_, run) => run()
  }
  const runtime = {
    requireStore: () => ({ getSettings: () => settings }),
    getUsageRateLimits: () => null,
    onAntigravityAccountSwitched: async ({
      from,
      to,
      keepRunning
    }: {
      from: string | null
      to: string | null
      keepRunning?: true
    }) => {
      expect(keepRunning).toBe(true)
      if (to === null) {
        unverified.push(from)
      } else {
        moves.push(to)
      }
      return {}
    }
  }
  const tick = (duringFlush?: () => void, sweep = request) =>
    switchAntigravityAfterLimit(sweep, {
      settings: () => settings,
      saveHistory: (antigravity) => {
        settings = { ...settings, automaticAccountSwitchHistory: { antigravity } }
      },
      flushHistory: async () => {
        await writeFile(historyPath, JSON.stringify(settings.automaticAccountSwitchHistory))
        duringFlush?.()
      },
      runtime,
      rateLimits: {
        antigravityAutomaticReading: () => (enabled ? reading : null),
        readAntigravityQuotaEvidence: async () => {
          const id = reading.usageMetadata?.readingAccount?.accountId
          return id
            ? ((await service.runPromptFreeUsageOp((deps) =>
                readStoredAntigravityQuotaEvidence(deps, id, reading, () => NOW)
              )) ?? null)
            : null
        }
      },
      launchEnvironment: async () => {
        preflights += 1
        return { ...process.env, HOME: root, USERPROFILE: root }
      },
      now: () => NOW,
      service
    })
  return {
    tick,
    preflights: () => preflights,
    unverified,
    settings: () => settings,
    request,
    moves,
    disableExperiment: () => {
      settings = { ...settings, experimentalAccountSwitching: false }
    },
    consent: (acceptedAt: number | undefined) => {
      settings = {
        ...settings,
        automaticAccountSwitching: acceptedAt === undefined ? undefined : { acceptedAt }
      }
    },
    disableUsage: () => {
      enabled = false
    },
    stop: () => {
      current = false
    },
    manual: () => service.selectAccount('c'),
    state: () => service.readSelection(),
    verify: () => service.listAccounts(),
    native: () => readFile(path, 'utf8'),
    replaceNative: (contents: string) => writeFile(path, contents),
    written: () => nativeWritten,
    history: () => settings.automaticAccountSwitchHistory?.antigravity,
    restart: async () => {
      settings = {
        ...settings,
        automaticAccountSwitchHistory: JSON.parse(await readFile(historyPath, 'utf8'))
      }
      service = reopen()
    },
    exhaustDestination: () => {
      const returned = account('a', SOURCE, 0.8)
      const spent = account('b', DESTINATION, 0)
      vault = { ...vault, accounts: [returned, spent, third] }
      reading = spent.usage[0].rateLimits
      cuts[0].record.launchedAccount = { accountHome: home, accountId: 'b', fence: FENCE }
      cuts[0].cut.turnEndedAt = NOW
    }
  }
}

it('does not prepare a hold or read quota evidence without atomic exchange support', async () => {
  const rig = await fixture({ exchangeUnavailable: true })
  rig.consent(NOW - 3)
  expect(await rig.tick()).toBeUndefined()
  expect(rig.preflights()).toBe(0)
  expect(rig.history()).toBeUndefined()
  expect(await rig.native()).toBe(SOURCE)
})

it.runIf(exchangeSupported)(
  'consumes simultaneous cuts once across restart and holds the displaced login until reset',
  async () => {
    const rig = await fixture()
    await rig.tick()
    rig.consent(0)
    await rig.tick()
    expect(await rig.native()).toBe(SOURCE)
    rig.consent(NOW - 3)
    rig.request.cuts[1].cut.resetsAt = RESET + 1
    expect(await rig.tick()).toMatchObject({ id: 'one', movedTo: 'b@example.invalid' })
    expect(await rig.native()).toBe(DESTINATION)
    expect((await rig.state()).selectedAccountId).toBe('b')
    expect(rig.history()).toEqual({
      through: NOW - 1,
      advances: [{ accountId: 'a', spentUntil: RESET + 1, exhaustedAt: NOW }]
    })

    await rig.restart()
    expect(await rig.tick()).toBeUndefined()
    rig.exhaustDestination()
    expect(await rig.tick()).toBeUndefined()
    expect(rig.moves).toEqual(['b'])
  }
)

it.runIf(exchangeSupported)(
  'resumes the same conversation and model through the host after a verified automatic selection',
  async () => {
    const accounts = await fixture()
    accounts.consent(NOW - 1_000)
    const accountHome = accounts.request.cuts[0].home
    const baseSpec = acpLaunchSpecFor('antigravity')!
    const hostSpec = acpLaunchSpecForAccount(baseSpec, accountHome)
    const current = () => accounts.moves.at(-1) ?? 'a'
    const spec = {
      ...hostSpec,
      account: { ...hostSpec.account, prepare: undefined },
      observeChildSessions: undefined,
      launchGate: undefined,
      launchAccount: {
        ...hostSpec.launchAccount,
        atLaunch: async () => current(),
        current,
        target: current
      }
    }
    let host: StructuredAgentSessionHost | undefined
    const agents: AcpScriptedAgent[] = []
    const launchFor = async (handle?: AgentSessionProviderHandle | null) => {
      const key = current()
      return {
        spec,
        command: 'agy',
        prefixArgs: [],
        args: [],
        cwd: root,
        accountHome,
        env: { HOME: root, USERPROFILE: root },
        envToDelete: [],
        fullAccess: false,
        preparedAccount: { key, target: key },
        resume: handle
          ? {
              sessionId: handle.nativeId,
              key: handle.nativeId,
              cursor: handle.resumeCursor,
              mayBeUnsaved: async () => false,
              lossKeys: []
            }
          : null
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      accountSwitchingEnabled: () => accounts.settings().experimentalAccountSwitching === true,
      spec,
      now: () => NOW,
      resolveLaunch: ({ identity }) => launchFor(identity.providerHandle),
      readLaunch: (identity) => launchFor(identity.providerHandle),
      connect: (launch, options) => {
        const agent = new AcpScriptedAgent()
        const alternateModel = 'gemini-3.5-flash-low'
        const first = agents.length === 0
        let currentModel = first ? MODEL : alternateModel
        agents.push(agent)
        const mode = {
          id: 'mode',
          category: 'mode',
          type: 'select',
          name: 'Mode',
          currentValue: 'default',
          options: [{ value: 'default', name: 'Default' }]
        }
        const configOptions = () => [
          mode,
          {
            id: 'model',
            category: 'model',
            type: 'select',
            name: 'Model',
            currentValue: currentModel,
            options: (first ? [MODEL] : [MODEL, alternateModel]).map((value) => ({
              value,
              name: value
            }))
          }
        ]
        agent.on('initialize', (frame) =>
          agent.reply(frame, {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        agent.on('session/new', (frame) =>
          agent.reply(frame, { sessionId: 'one', configOptions: configOptions() })
        )
        agent.on('session/resume', (frame) =>
          agent.reply(frame, { configOptions: configOptions() })
        )
        agent.on('session/set_config_option', (frame) => {
          if (
            typeof frame.params === 'object' &&
            frame.params !== null &&
            'configId' in frame.params &&
            frame.params.configId === 'model' &&
            'value' in frame.params &&
            typeof frame.params.value === 'string'
          ) {
            currentModel = frame.params.value
          }
          agent.reply(frame, { configOptions: configOptions() })
        })
        return new FakeAcpChild(launch, options, agent)
      },
      dataDirectory: root,
      readProcessStartTime: async () => 1,
      stopGraceMs: 1_000,
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const agentsRegistry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(baseSpec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(agentsRegistry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        agent: 'antigravity',
        provider: 'antigravity',
        accountHome,
        providerHandle: undefined
      },
      now: () => NOW,
      hostDeps: { agents: agentsRegistry, adapter: router },
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isAccountSwitchingEnabled: () => accounts.settings().experimentalAccountSwitching === true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAfter: (provider) =>
          automaticAccountSwitchAfter(accounts.settings(), provider),
        switchAccountAfterLimit: (request) => accounts.tick(undefined, request)
      }
    })
    host = rig.host
    try {
      await rig.store.setSessionTabVisibility(HOST_TEST_SESSION, true)
      expect(await rig.send('Reach quota.').result).toMatchObject({ ok: true })
      await vi.waitFor(() =>
        expect(agents[0]?.frames).toContainEqual(
          expect.objectContaining({ method: 'session/prompt' })
        )
      )
      const firstPrompt = agents[0].frames.find(({ method }) => method === 'session/prompt')!
      agents[0].fail(firstPrompt, -32603, 'Internal error', {
        details: 'Individual quota reached. Resets in 1m.'
      })
      const { journal } = await host.conversation(HOST_TEST_SESSION)
      await vi.waitFor(async () =>
        expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 0 })
      )
      await host.usageLimitContinue.tick()
      expect(await accounts.native()).toBe(DESTINATION)
      expect(accounts.moves).toEqual(['b'])
      expect(await host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })).toMatchObject(
        {
          ok: true,
          page: {
            items: expect.arrayContaining([
              expect.objectContaining({
                body: expect.objectContaining({
                  kind: 'status',
                  text: 'Moved to b@example.invalid.'
                })
              })
            ])
          }
        }
      )
      const next = rig.send('Continue here.', undefined, {
        fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
      })
      expect(await next.result).toMatchObject({ ok: true })
      await vi.waitFor(() =>
        expect(agents[1]?.frames).toContainEqual(
          expect.objectContaining({
            method: 'session/resume',
            params: expect.objectContaining({ sessionId: 'one' })
          })
        )
      )
      await vi.waitFor(() =>
        expect(agents[1].frames).toContainEqual(
          expect.objectContaining({
            method: 'session/prompt',
            params: expect.objectContaining({ sessionId: 'one' })
          })
        )
      )
      const promptIndex = agents[1].frames.findIndex(({ method }) => method === 'session/prompt')
      expect(agents[1].frames.slice(0, promptIndex)).toContainEqual(
        expect.objectContaining({
          method: 'session/set_config_option',
          params: expect.objectContaining({ configId: 'model', value: MODEL })
        })
      )
      const resumed = rig.store.getRecord(HOST_TEST_SESSION)!
      expect(resumed.launchedAccount?.accountId).toBe('b')
      expect(
        readAgyConversationBackend(resumed.providerHandleChain.at(-1)?.handle.resumeCursor)?.model
      ).toBe(MODEL)
      agents[1].reply(
        agents[1].frames.find(({ method }) => method === 'session/prompt')!,
        { stopReason: 'end_turn' }
      )
      await vi.waitFor(async () =>
        expect(
          await host?.history({
            sessionId: HOST_TEST_SESSION,
            direction: 'tail'
          })
        ).toMatchObject({
          ok: true,
          page: {
            items: expect.arrayContaining([
              expect.objectContaining({
                body: expect.objectContaining({
                  kind: 'turn',
                  state: 'completed',
                  userItemId: agentJournalSubmissionKey(next.id)
                })
              })
            ])
          }
        })
      )
      await host.close(HOST_TEST_SESSION, 'evict')
    } finally {
      await router.closeAll()
      await rig.dispose()
      agents.forEach((agent) => agent.close())
    }
  }
)

it.runIf(exchangeSupported).each(['unknown', 'stale', 'locked'] as const)(
  'declines a cut with %s evidence',
  async (gap) => {
    const rig = await fixture({ [gap]: true })
    rig.consent(NOW - 3)
    expect(await rig.tick()).toBeUndefined()
    expect(rig.written()).toBe(false)
    expect(await rig.native()).toBe(SOURCE)
  }
)

it.runIf(exchangeSupported).each([100, 1_000])(
  'bounds repeated preflight on the same quota reading across %i affected chats',
  async (count) => {
    const rig = await fixture({ unknown: true })
    rig.consent(NOW - 3)
    rig.request.cuts = Array.from({ length: count }, (_, index) => ({
      ...rig.request.cuts[0],
      id: String(index)
    }))
    await rig.tick()
    await rig.tick()
    expect(rig.preflights()).toBe(1)
    expect(await rig.native()).toBe(SOURCE)
  }
)

it.runIf(exchangeSupported)(
  'advances a later cut when the first conversation has no transcript',
  async () => {
    const rig = await fixture()
    rig.consent(NOW - 3)
    rig.request.cuts[0].record.providerHandleChain[0].handle.nativeId = 'not-on-disk'
    expect(await rig.tick()).toBeUndefined()
    expect(await rig.tick()).toMatchObject({ id: 'two' })
    expect(rig.preflights()).toBe(2)
  }
)

it.runIf(exchangeSupported)(
  'keeps pending verification tied to the grant saved before the native write',
  async () => {
    const rig = await fixture({ failReadback: true })
    rig.consent(NOW - 3)
    await expect(rig.tick()).rejects.toThrow('native readback failed')
    await rig.replaceNative(credential('b', 4))
    await rig.restart()
    expect((await rig.verify()).selectedAccountId).toBe('a')
    expect((await rig.verify()).selectedAccountId).toBe('a')
  }
)

it.runIf(exchangeSupported).each(['stop', 'consent', 'usage', 'manual', 'experiment'] as const)(
  'rechecks %s after flushing the hold, before publishing the login',
  async (change) => {
    const rig = await fixture()
    rig.consent(NOW - 3)
    let manual: ReturnType<typeof rig.manual> | undefined
    expect(
      await rig.tick(() => {
        if (manual) {
          return
        }
        switch (change) {
          case 'stop':
            rig.stop()
            break
          case 'consent':
            rig.consent(undefined)
            break
          case 'usage':
            rig.disableUsage()
            break
          case 'experiment':
            rig.disableExperiment()
            break
          case 'manual':
            manual = rig.manual()
            break
        }
      })
    ).toBeUndefined()
    await manual
    expect(await rig.native()).toBe(change === 'manual' ? THIRD : SOURCE)
    expect(rig.moves).toEqual([])
    expect(rig.history()).toBeUndefined()
  }
)

it.runIf(exchangeSupported)(
  'keeps the durable hold when the native write lands and readback fails',
  async () => {
    const rig = await fixture({ failReadback: true })
    rig.consent(NOW - 3)
    await expect(rig.tick()).rejects.toThrow('native readback failed')
    expect(rig.unverified).toEqual(['a'])
    expect(await rig.native()).toBe(DESTINATION)
    expect((await rig.state()).selectedAccountId).toBe('a')
    await rig.restart()
    expect(rig.history()?.advances).toEqual([
      { accountId: 'a', spentUntil: RESET, exhaustedAt: NOW }
    ])
    expect(await rig.tick()).toBeUndefined()
    expect((await rig.verify()).selectedAccountId).toBe('b')
    expect(rig.moves).toEqual([])
  }
)
