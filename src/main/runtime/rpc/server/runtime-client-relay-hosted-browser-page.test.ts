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
const methods = [pageMethod('browser.testPageCall'), pageMethod('browser.tabClose')]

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
  } as never
  const laptop = server['deviceRegistry']!.addDevice('Laptop', 'runtime')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
  const socket = {
    connectionId: `socket-${laptop.deviceId}`,
    device: { ...devicePrincipalOf(laptop), deviceToken: laptop.token },
    transcriptHashB64: null,
    clientCapabilities: [],
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket
  const call = async (page: string, method = 'browser.testPageCall') => {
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

it("sends a close of a page hosted here to the WSL host, which owns the page's record", async () => {
  handler.mockClear()
  const { forward, call } = desktop()

  await call('hosted-page', 'browser.tabClose')
  expect(handler).not.toHaveBeenCalled()
  expect(forward).toHaveBeenCalledTimes(1)
  expect(forward.mock.calls[0]![1]).toBe('wsl-ubuntu')
})
