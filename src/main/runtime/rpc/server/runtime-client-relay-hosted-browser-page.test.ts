// A paired desktop's browser call to a page this desktop hosts for its own WSL host, through the
// desktop's real socket handler: it runs here, as a phone's does, because the WSL host can't
// screencast a client-placed page. Any other page still goes to the host.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { localHostedBrowserPageRequest } from '../../mobile-desktop-relay/hosted-browser-page-route'
import { devicePrincipalOf } from './pairing/device-principal'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const handler = vi.fn((params: unknown) => ({ ranHere: params }))
const pageMethod = (name: string) =>
  defineMethod({
    name,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.looseObject({ page: z.string(), worktree: z.string().optional() }),
    handler: (params) => handler(params)
  })
// Sound and site display have no route through the host to this render, so they must stay here.
const RENDER_CALLS = [
  'browser.screencast',
  'browser.mouseClick',
  'browser.goto',
  'browser.setAudioMuted',
  'browser.setSiteColorScheme'
]
const RECORD_CALLS = [
  'browser.tabClose',
  'browser.tabShow',
  'browser.tabSetProfile',
  'browser.clientPage.initializationAction'
]
const methods = [...RENDER_CALLS, ...RECORD_CALLS].map(pageMethod)

function desktop(options: { ownsWslHost?: boolean } = {}) {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods,
    userDataPath: mkdtempSync(join(tmpdir(), 'runtime-client-relay-hosted-'))
  })
  server['parts'].identity.load()
  const forward = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these members of the relay.
  vi.spyOn(server['parts'].serverRelay, 'relay', 'get').mockReturnValue({
    runtimeHosts: {
      owns: async (environmentId: string) =>
        options.ownsWslHost !== false && environmentId === 'wsl-ubuntu',
      relaysRuntimeClients: true
    },
    binaryLanes: { expect: () => () => {} },
    forward,
    localRequestFor: (request: Parameters<typeof localHostedBrowserPageRequest>[0], id: string) =>
      localHostedBrowserPageRequest(
        request,
        id,
        (environmentId, page) => environmentId === 'wsl-ubuntu' && page === 'hosted-page'
      ),
    forwardClientCapabilities: () => {},
    phonesChanged: () => {}
  } as never)
  const laptop = server['parts'].identity.deviceRegistry!.addDevice('Laptop', 'runtime')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
  const socket = {
    connectionId: `socket-${laptop.deviceId}`,
    device: { ...devicePrincipalOf(laptop), deviceToken: laptop.token },
    transcriptHashB64: null,
    clientCapabilities: [],
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket
  const call = async (page: string, method = 'browser.mouseClick') => {
    const replies: { ok: boolean; result?: unknown; error?: { code: string } }[] = []
    await server['parts'].webSocketRequests.handle(
      JSON.stringify({
        id: `call-${page}`,
        method,
        executionHost: 'runtime:wsl-ubuntu',
        params: { page, worktree: 'id:server-side-worktree' }
      }),
      (reply: string) => void replies.push(JSON.parse(reply)),
      () => true,
      undefined,
      undefined,
      null,
      socket
    )
    return replies.at(-1)
  }
  return { forward, call }
}

it('refuses a hosted page call that admission refuses, without running it here or relaying it', async () => {
  handler.mockClear()
  const { forward, call } = desktop({ ownsWslHost: false })

  expect(await call('hosted-page')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(handler).not.toHaveBeenCalled()
  expect(forward).not.toHaveBeenCalled()
})
