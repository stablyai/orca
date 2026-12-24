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
  server['loadPairingIdentity']()
  const forward = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these members of the relay.
  server['mobileDesktopRelay'] = {
    runtimeHosts: {
      owns: async (environmentId: string) =>
        options.ownsWslHost !== false && environmentId === 'wsl-ubuntu'
    },
    binaryLanes: { expect: () => () => {}, closedWhileRouting: () => false },
    forward,
    localRequestFor: (request: Parameters<typeof localHostedBrowserPageRequest>[0], id: string) =>
      localHostedBrowserPageRequest(
        request,
        id,
        (environmentId, page) => environmentId === 'wsl-ubuntu' && page === 'hosted-page'
      ),
    bringUpHostedPage: async () => null,
    forwardClientCapabilities: () => {},
    phonesChanged: () => {}
  } as never
  const laptop = server['deviceRegistry']!.addDevice('Laptop', 'runtime')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
  const socket = {
    connectionId: `socket-${laptop.deviceId}`,
    ws: { readyState: 1, OPEN: 1 },
    device: { ...devicePrincipalOf(laptop), deviceToken: laptop.token },
    transcriptHashB64: null,
    clientCapabilities: [],
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket
  const call = async (page: string, method = 'browser.mouseClick') => {
    const replies: { ok: boolean; result?: unknown; error?: { code: string } }[] = []
    await server['handleWebSocketMessage'](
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

it('runs a call to a page this desktop hosts for its WSL host here, and relays any other page', async () => {
  const { forward, call } = desktop()

  expect(await call('hosted-page')).toMatchObject({ ok: true })
  expect(forward).not.toHaveBeenCalled()
  // The host's worktree selector can't resolve here; the page id is what names it.
  expect(handler).toHaveBeenCalledWith({ page: 'hosted-page' })

  handler.mockClear()
  await call('host-page')
  expect(handler).not.toHaveBeenCalled()
  expect(forward).toHaveBeenCalledTimes(1)
  expect(forward.mock.calls[0]![1]).toBe('wsl-ubuntu')
})

it('refuses a hosted page call that admission refuses, without running it here or relaying it', async () => {
  handler.mockClear()
  const { forward, call } = desktop({ ownsWslHost: false })

  expect(await call('hosted-page')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(handler).not.toHaveBeenCalled()
  expect(forward).not.toHaveBeenCalled()
})

// One per class: the streamed view, input, navigation, sound and site display run on the render here.
it.each(RENDER_CALLS)('serves %s for a page hosted here', async (method) => {
  handler.mockClear()
  const { forward, call } = desktop()

  expect(await call('hosted-page', method)).toMatchObject({ ok: true })
  expect(handler).toHaveBeenCalledWith({ page: 'hosted-page' })
  expect(forward).not.toHaveBeenCalled()
})

// Close, show and profile change the WSL host's record of the page, so the host gets them.
it.each(RECORD_CALLS)('sends %s for a page hosted here to the WSL host', async (method) => {
  handler.mockClear()
  const { forward, call } = desktop()

  await call('hosted-page', method)
  expect(handler).not.toHaveBeenCalled()
  expect(forward).toHaveBeenCalledTimes(1)
  expect(forward.mock.calls[0]![1]).toBe('wsl-ubuntu')
})
