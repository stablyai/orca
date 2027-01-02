import { expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { DESKTOP_RPC_CALLER, type RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'
import { BROWSER_PROFILE_METHODS } from './browser-profile-rpc-methods'

const CLEARS = [
  'browser.profileClearCookies',
  'browser.profileClearDefaultCookies',
  'browser.profileClearGoogleCookies'
]

it("clears a profile's cookies for the person's Orca, never for an agent's CLI", async () => {
  const cases: [RpcCallerIdentity, boolean][] = [
    [{ kind: 'local-cli' }, false],
    [{ kind: 'paired-device', deviceId: 'server-agent', agent: true }, false],
    [{ kind: 'desktop' }, true],
    [{ kind: 'paired-device', deviceId: 'paired-desktop' }, true]
  ]
  for (const name of CLEARS) {
    const method = BROWSER_PROFILE_METHODS.find((entry) => entry.name === name)!
    for (const [caller, allowed] of cases) {
      const runtime = {
        browserProfileClearCookies: vi.fn(async () => ({ cleared: true })),
        browserProfileClearDefaultCookies: vi.fn(async () => ({ cleared: true })),
        browserProfileClearGoogleCookies: vi.fn(async () => ({ cleared: true }))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only reach the clear commands.
      const context = { runtime, caller } as unknown as RpcContext
      const params = { profileId: 'work', executorRuntimeId: 'server' }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every clear method takes these params.
      const handler = method.handler as (params: unknown, context: RpcContext) => Promise<unknown>
      if (allowed) {
        await expect(handler(params, context)).resolves.toEqual({ cleared: true })
      } else {
        await expect(handler(params, context)).rejects.toThrow("Agents can't clear")
        expect(runtime.browserProfileClearCookies).not.toHaveBeenCalled()
        expect(runtime.browserProfileClearDefaultCookies).not.toHaveBeenCalled()
        expect(runtime.browserProfileClearGoogleCookies).not.toHaveBeenCalled()
      }
    }
  }
})

it("hands its browsers' cookies to the app on a paired computer and to nothing else", async () => {
  const paired = { kind: 'runtime-paired', grants: [] } as const
  const app: RpcDispatchStreamingOptions = {
    callerScope: paired,
    clientKind: 'runtime',
    pairedDeviceId: 'desktop-1',
    clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  }
  const refused: Record<string, RpcDispatchStreamingOptions> = {
    "this host's own orca CLI": {},
    "this host's own window": { caller: DESKTOP_RPC_CALLER },
    'the orca CLI over a desktop pairing': {
      ...app,
      clientCapabilities: [
        ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
        CLI_AGENT_CALLER_CLIENT_CAPABILITY
      ]
    },
    'a paired client that is no desktop app': { ...app, clientCapabilities: [] },
    'a paired web browser': { ...app, callerScope: { ...paired, browser: true } },
    'a phone': { ...app, callerScope: { kind: 'mobile' }, clientKind: 'mobile' },
    'a device paired through a desktop': { ...app, pairedDeviceParentId: 'desktop-1' },
    "a shared agent's teammate": {
      ...app,
      callerScope: { kind: 'bot-share', botId: 'b', accountId: 'a', workspaceTier: true }
    }
  }
  const read = vi.fn(async () => ({ ok: true, cookies: [] }))
  const edgeCommands = {
    getBrowserCommands: () => ({ browserProfileReadSourceCookies: read })
  }
  const runtime = {
    parts: {
      host: { getRuntimeId: () => 'runtime-test' },
      browser: { ...noClientBrowserPages, edgeCommands }
    }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime id; this handler calls only the stubbed method.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: BROWSER_PROFILE_METHODS
  })
  const call = (options: RpcDispatchStreamingOptions) =>
    dispatcher.dispatch(
      {
        id: '1',
        authToken: 'test',
        method: 'browser.profileReadSourceCookies',
        params: { browserFamily: 'chrome' }
      },
      options
    )

  for (const [who, options] of Object.entries(refused)) {
    await expect(call(options), who).resolves.toMatchObject({ ok: false })
  }
  expect(read).not.toHaveBeenCalled()
  await expect(call(app)).resolves.toMatchObject({ ok: true })
})
