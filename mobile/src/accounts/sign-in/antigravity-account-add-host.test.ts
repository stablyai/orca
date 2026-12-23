// A phone adding an Antigravity account: the shared run and the phone's transport, over the encrypted
// mobile WebSocket, into the desktop RPC server's real accounts.antigravityChatSignIn* handlers. Only
// agy's process, its launch environment and the saved-account store are stood in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

type FakeAgy = {
  stdout: import('node:stream').PassThrough
  stdin: import('node:stream').PassThrough
  emit: (event: string, ...args: unknown[]) => boolean
  kill: ReturnType<typeof vi.fn>
}

const agy = vi.hoisted((): { spawned: FakeAgy[] } => ({ spawned: [] }))
vi.mock('@orca/process-host', async (original) => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  return {
    ...(await original<object>()),
    spawnProcess: () => {
      const child: FakeAgy = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
        pid: 4242,
        // A stopped login exits, as agy does on SIGTERM.
        kill: vi.fn(() => setTimeout(() => child.emit('close', null, 'SIGTERM'), 0))
      })
      agy.spawned.push(child)
      return child
    }
  }
})

// agy's login before the sign-in, then the one it signs in to; each save is recorded, and ends
// once `hold` settles.
const vault = vi.hoisted((): { saves: unknown[]; hold?: Promise<void> } => ({ saves: [] }))
vi.mock('@orca/test-host/main/antigravity/native-account-host', async (original) => {
  const state = (id: string) => ({
    accounts: [{ id, email: `${id}@example.com`, subject: id, authMethod: 'oauth' }],
    activeAccountId: id,
    currentAccount: { email: `${id}@example.com`, subject: id, authMethod: 'oauth' },
    selectedAccountId: id
  })
  return {
    ...(await original<object>()),
    getAntigravityAccountService: async () => ({
      settled: async () => {},
      listAccounts: async () => state('before'),
      addCurrentAccount: async (options: unknown) => {
        vault.saves.push(options)
        const saved = state(vault.saves.length === 1 ? 'before' : 'added')
        await vault.hold
        return saved
      }
    })
  }
})
// The computer's shell environment agy launches with.
const launch = vi.hoisted((): { env: Record<string, string> } => ({ env: {} }))
vi.mock(
  '@orca/test-host/main/runtime/agent-session/launch/structured-agent-launch-support',
  async (original) => ({
    ...(await original<object>()),
    resolveHostStructuredAgentLaunchEnvironment: async () => launch.env
  })
)
vi.mock('@orca/test-host/main/runtime/rpc/methods/accounts/agy-sign-in-host', () => ({
  createAgySignInHost: (_runtime: unknown, selection: { saveCurrent: () => Promise<void> }) => ({
    agy: async () => ({ command: 'agy', env: {} }),
    signedIn: (intent: string) => (intent === 'changeAccount' ? selection.saveCurrent() : undefined)
  })
}))

import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '@orca/test-host/shared/app-lifecycle/app-environment'
import { HostAccountSignInRun } from '@orca/test-host/shared/agent-accounts/host-account-sign-in-run'
import type { RelayedSignInProvider } from '@orca/test-host/shared/agent-accounts/host-account-sign-in-types'
import { parsePairingCode } from '@orca/test-host/shared/remote-runtime/pairing/pairing'
import type { RuntimeStore } from '@orca/test-host/main/runtime/construction/runtime-store-contract'
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { ANTIGRAVITY_ACCOUNT_METHODS } from '@orca/test-host/main/runtime/rpc/methods/accounts/antigravity-accounts'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
import {
  phoneAccountSignInTransport,
  type PhoneHostAccountSignInStatus
} from '@orca/test-mobile/accounts/sign-in/host-account-sign-in-operations'

// A Start the computer accepted, with the flow it answered.
const Started = z.object({ ok: z.literal(true), result: z.object({ flowId: z.string() }) })

const LINK =
  'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=phone42'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  agy.spawned.length = 0
  vault.saves.length = 0
  vault.hold = undefined
  launch.env = {}
})

/** Starts the desktop's RPC server; each `pair` is another phone paired with it. */
async function startHost(): Promise<{ pair: () => Promise<RpcClient> }> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-phone-agy-add-'))
  const previousAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? userDataPath : join(userDataPath, name)),
    getAppPath: () => userDataPath,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sign-in handlers read settings only to resolve the mocked launch environment; status.get probes read none.
  const runtime = new OrcaRuntimeService({ getSettings: () => ({}) } as unknown as RuntimeStore)
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...ANTIGRAVITY_ACCOUNT_METHODS]
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    if (previousAppEnv) {
      setAppEnvironment(previousAppEnv)
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })
  return {
    pair: async () => {
      const offer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'mobile',
        name: 'Phone'
      })
      if (!offer.available) {
        throw new Error('pairing unavailable')
      }
      const { endpoint, deviceToken, publicKeyB64 } = parsePairingCode(offer.pairingUrl)!
      const app = createStableLogicalRpcClient(connect(endpoint, deviceToken, publicKeyB64), 'lan')
      cleanups.push(() => app.close())
      await vi.waitFor(() => expect(app.getState()).toBe('connected'), { timeout: 20_000 })
      return app
    }
  }
}

const pairPhone = async (): Promise<RpcClient> => (await startHost()).pair()

/** Starts the phone's Add account and waits for agy to print Google's link on the computer. */
async function startAdd(app: RpcClient) {
  const run = new HostAccountSignInRun<PhoneHostAccountSignInStatus, RelayedSignInProvider>(
    'antigravity',
    undefined,
    phoneAccountSignInTransport(app, 'antigravity'),
    () => {}
  )
  const done = run.run()
  done.catch(() => {})
  await vi.waitFor(() => expect(agy.spawned).toHaveLength(1), { timeout: 10_000 })
  const child = agy.spawned[0]!
  child.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(run.status?.phase).toBe('waiting'), { timeout: 10_000 })
  return { run, done, child }
}

// Each test starts a real desktop RPC server and pairs a phone over an encrypted WebSocket.
describe('phone adds an Antigravity account over real RPC', { timeout: 60_000 }, () => {
  it("relays Google's link and the pasted code, and finishes once the computer saved the account", async () => {
    const { run, done, child } = await startAdd(await pairPhone())
    expect(run.status?.prompt).toEqual({ url: LINK, userCode: null, needsCode: true })
    let typed = ''
    child.stdin.on('data', (chunk: Buffer) => {
      typed += chunk.toString()
    })

    await run.submitCode('4/0AeanS-phone-code')
    // agy's verifying status drops the link; the phone keeps showing the steps that led there.
    expect(run.status).toMatchObject({ phase: 'verifying', prompt: { url: LINK } })
    expect(typed).toBe('4/0AeanS-phone-code\n')

    child.emit('close', 0, null)
    await expect(done).resolves.toMatchObject({ phase: 'signedIn' })
    // agy's earlier login, kept before the sign-in replaced it, then the account it signed in to.
    expect(vault.saves).toEqual([{ keepUnidentified: true }, { replacing: 'before' }])
  })

  it('stops agy on the computer when the phone cancels', async () => {
    const { run, done, child } = await startAdd(await pairPhone())

    await run.cancel()
    await expect(done).rejects.toThrow('Antigravity sign-in was cancelled.')
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(vault.saves).toEqual([{ keepUnidentified: true }])
  })

  it("refuses a phone's plain sign-in, which would replace agy's login without saving it", async () => {
    const app = await pairPhone()

    for (const params of [{}, { intent: 'signIn' }]) {
      const answer = await app.sendRequest('accounts.antigravityChatSignInStart', params)
      expect(answer).toMatchObject({
        ok: false,
        error: { message: 'A phone can only add Antigravity accounts.' }
      })
    }
    expect(agy.spawned).toEqual([])
    expect(vault.saves).toEqual([])
  })

  it("saves nothing for a second phone's add while another phone's sign-in holds agy's login", async () => {
    const host = await startHost()
    const { run, done } = await startAdd(await host.pair())
    const other = await host.pair()

    const answer = await other.sendRequest('accounts.antigravityChatSignInStart', {
      intent: 'changeAccount'
    })
    expect(answer).toMatchObject({
      ok: false,
      error: { message: 'Antigravity sign-in is already in progress in another client.' }
    })
    // Only the first phone's save of the login agy had; agy's slot may now hold the one it signs in to.
    expect(vault.saves).toEqual([{ keepUnidentified: true }])

    await run.cancel()
    await expect(done).rejects.toThrow('Antigravity sign-in was cancelled.')
  })

  it("saves nothing for a second phone's add that arrives while the first phone's add saves agy's login", async () => {
    const host = await startHost()
    const [first, second] = [await host.pair(), await host.pair()]
    let saveEnds = (): void => {}
    vault.hold = new Promise((resolve) => (saveEnds = resolve))
    const add = { intent: 'changeAccount' }

    const firstAnswer = first.sendRequest('accounts.antigravityChatSignInStart', add)
    await vi.waitFor(() => expect(vault.saves).toHaveLength(1))
    const secondAnswer = second.sendRequest('accounts.antigravityChatSignInStart', add)
    // The computer has read the second phone's Start once it answers that phone's later request.
    await second.sendRequest('status.get', { probe: true })
    saveEnds()

    const [started, refused] = await Promise.all([firstAnswer, secondAnswer])
    const { flowId } = Started.parse(started).result
    await first.sendRequest('accounts.antigravityChatSignInCancel', { flowId })
    expect(refused).toMatchObject({
      ok: false,
      error: { message: 'Antigravity sign-in is already in progress in another client.' }
    })
    expect(vault.saves).toEqual([{ keepUnidentified: true }])
  })

  it("joins a phone's repeated add to the sign-in its first add starts", async () => {
    const app = await pairPhone()
    let saveEnds = (): void => {}
    vault.hold = new Promise((resolve) => (saveEnds = resolve))
    const add = { intent: 'changeAccount' }

    const firstAnswer = app.sendRequest('accounts.antigravityChatSignInStart', add)
    await vi.waitFor(() => expect(vault.saves).toHaveLength(1))
    const againAnswer = app.sendRequest('accounts.antigravityChatSignInStart', add)
    await app.sendRequest('status.get', { probe: true })
    saveEnds()

    const answers = await Promise.all([firstAnswer, againAnswer])
    const [first, again] = answers.map((answer) => Started.parse(answer).result.flowId)
    await app.sendRequest('accounts.antigravityChatSignInCancel', { flowId: first })
    expect(again).toBe(first)
    expect(vault.saves).toEqual([{ keepUnidentified: true }])
  })

  it("starts a phone's add after one whose save of agy's login failed", async () => {
    const app = await pairPhone()
    let saveFails = (): void => {}
    vault.hold = new Promise(
      (_, reject) => (saveFails = () => reject(new Error('Keychain locked.')))
    )

    const failed = app.sendRequest('accounts.antigravityChatSignInStart', {
      intent: 'changeAccount'
    })
    await vi.waitFor(() => expect(vault.saves).toHaveLength(1))
    saveFails()
    await expect(failed).resolves.toMatchObject({
      ok: false,
      error: { message: 'Keychain locked.' }
    })
    expect(agy.spawned).toEqual([])

    vault.hold = undefined
    const { run, done } = await startAdd(app)
    await run.cancel()
    await expect(done).rejects.toThrow('Antigravity sign-in was cancelled.')
  })

  // Last: on a host that lets it through, the flow it starts outlives the test.
  it("refuses a phone's add on a computer whose agy signs in with gcloud", async () => {
    launch.env = { AGY_ADC_AUTH: '1' }
    const app = await pairPhone()

    const answer = await app.sendRequest('accounts.antigravityChatSignInStart', {
      intent: 'changeAccount'
    })
    expect(answer).toMatchObject({
      ok: false,
      error: { message: 'This host uses gcloud. Unset AGY_ADC_AUTH to add a Google account.' }
    })
    expect(agy.spawned).toEqual([])
    expect(vault.saves).toEqual([])
  })
})
