// A paired desktop answers what a page's stream raised (a prompt, a file picker, a print, a
// download copy) with no page, only the request's id. For a page this desktop renders for its WSL
// host, its own stream raised it, so the answer must settle here; the WSL host never saw it.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, type RpcAnyMethodDeclaration } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import {
  localHostedBrowserPageRequest,
  type HostedBrowserPageRoute
} from '../../mobile-desktop-relay/hosted-browser-page-route'
import { holdsBrowserPageAnswer } from '../../../browser/guest-lifecycle/prompts/browser-page-answer-holders'
import { addBrowserPagePromptViewer } from '../../../browser/guest-lifecycle/prompts/browser-page-prompt-viewers'
import { openBrowserPagePrompt } from '../../../browser/guest-lifecycle/prompts/browser-page-prompts'
import { BROWSER_SCREENCAST_METHODS } from '../methods/browser/browser-screencast'
import { devicePrincipalOf } from './pairing/device-principal'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const handler = vi.fn((params: unknown) => ({ ranHere: params }))
const stub = (name: string) =>
  defineMethod({
    name,
    permission: 'workspace',
    share: 'not-shared',
    params: z.looseObject({}),
    handler: (params) => handler(params)
  })
const ANSWERS = [
  ['browser.fileChooserAnswer', 'requestId'],
  ['browser.readPrintPdf', 'printId'],
  ['browser.releasePrintPdf', 'printId'],
  ['browser.downloadCopyStream', 'copyId'],
  ['browser.releaseDownloadCopy', 'copyId']
] as const

function desktop(
  methods: readonly RpcAnyMethodDeclaration[],
  route: Omit<HostedBrowserPageRoute, 'hostsBrowserPage'> = {}
) {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods,
    userDataPath: mkdtempSync(join(tmpdir(), 'runtime-client-relay-answers-'))
  })
  server['loadPairingIdentity']()
  const forward = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these members of the relay.
  server['mobileDesktopRelay'] = {
    runtimeHosts: { owns: async (environmentId: string) => environmentId === 'wsl-ubuntu' },
    binaryLanes: { expect: () => () => {} },
    forward,
    localRequestFor: (request: Parameters<typeof localHostedBrowserPageRequest>[0], id: string) =>
      localHostedBrowserPageRequest(request, id, { hostsBrowserPage: () => true, ...route }),
    forwardClientCapabilities: () => {},
    phonesChanged: () => {}
  } as never
  const registry = server['deviceRegistry']!
  const device = (name: string) => {
    const entry = registry.addDevice(name, 'runtime')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
    const socket = {
      connectionId: `socket-${entry.deviceId}`,
      device: { ...devicePrincipalOf(entry), deviceToken: entry.token },
      transcriptHashB64: null,
      clientCapabilities: [],
      transport: { transport: 'direct' }
    } as unknown as AuthenticatedMobileSocket
    const call = async (method: string, params: Record<string, unknown>) => {
      const replies: { ok: boolean; result?: unknown; error?: { code: string } }[] = []
      await server['handleWebSocketMessage'](
        JSON.stringify({
          id: `call-${method}`,
          method,
          executionHost: 'runtime:wsl-ubuntu',
          params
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
    return { deviceId: entry.deviceId, call }
  }
  return { forward, device }
}

function mockGuest(id: number): Electron.WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed and the navigation and destroyed events.
  const guest = new EventEmitter() as unknown as Electron.WebContents
  Object.assign(guest, { id, isDestroyed: () => false })
  return guest
}

it("settles a prompt this desktop's stream raised here, and only for the device it asked", async () => {
  const { forward, device } = desktop(BROWSER_SCREENCAST_METHODS, {
    holdsPageAnswer: holdsBrowserPageAnswer
  })
  const laptop = device('Laptop')
  const other = device('Other laptop')
  const page = mockGuest(4101)
  const show = vi.fn()
  addBrowserPagePromptViewer(page.id, { pairedDeviceId: laptop.deviceId, show, close() {} })
  const settle = vi.fn()
  openBrowserPagePrompt({
    kind: 'site-permission',
    requester: page,
    target: 'stream-viewers',
    details: () => ({ origin: 'https://meet.example', permissions: ['camera'] }),
    parseAnswer: (value) => (value === 'allow' || value === 'block' ? value : undefined),
    settle
  })
  const { requestId } = show.mock.calls[0]![0]

  // Another device's answer is still refused here, and never sent to the WSL host.
  expect(
    await other.call('browser.pagePromptAnswer', { requestId, answer: 'allow' })
  ).toMatchObject({ ok: true, result: { result: 'rejected' } })
  expect(settle).not.toHaveBeenCalled()

  expect(
    await laptop.call('browser.pagePromptAnswer', { requestId, answer: 'allow' })
  ).toMatchObject({ ok: true, result: { result: 'answered' } })
  expect(settle).toHaveBeenCalledWith('allow')
  expect(forward).not.toHaveBeenCalled()

  // A prompt this desktop doesn't hold (answered, or raised by the host itself) goes to the host.
  await laptop.call('browser.pagePromptAnswer', { requestId, answer: 'allow' })
  expect(forward).toHaveBeenCalledTimes(1)
  expect(forward.mock.calls[0]![1]).toBe('wsl-ubuntu')
})

it.each(ANSWERS)('serves %s here only when this desktop holds its id', async (method, field) => {
  handler.mockClear()
  const { forward, device } = desktop([stub(method)], {
    holdsPageAnswer: (answered, id) => answered === method && id === 'held'
  })
  const laptop = device('Laptop')

  expect(await laptop.call(method, { [field]: 'held', worktree: 'id:host' })).toMatchObject({
    ok: true
  })
  // The host's worktree selector can't resolve here; the id is what names the answer.
  expect(handler).toHaveBeenCalledWith({ [field]: 'held' })
  expect(forward).not.toHaveBeenCalled()

  handler.mockClear()
  await laptop.call(method, { [field]: 'elsewhere' })
  expect(handler).not.toHaveBeenCalled()
  expect(forward).toHaveBeenCalledTimes(1)
})

it.each([
  ['browser.dropFiles', { page: 'hosted-page', x: 1, y: 2 }],
  ['browser.fileChooserAnswer', { requestId: 'held' }]
])(
  'opens the files the WSL host staged for %s through the paths this desktop reads',
  async (method, params) => {
    handler.mockClear()
    const { device } = desktop([stub(method)], {
      holdsPageAnswer: () => true,
      localStagedFilePaths: (environmentId, files) =>
        environmentId === 'wsl-ubuntu' ? { files: files.map((file) => `\\\\share${file}`) } : null
    })

    await device('Laptop').call(method, { ...params, files: ['/home/me/a.txt'] })
    expect(handler).toHaveBeenCalledWith({ ...params, files: ['\\\\share/home/me/a.txt'] })
  }
)

it.each([
  ['browser.dropFiles', { page: 'hosted-page', x: 1, y: 2 }],
  ['browser.fileChooserAnswer', { requestId: 'held' }]
])(
  'refuses %s when this desktop will not open the staged files, and relays nothing',
  async (method, params) => {
    handler.mockClear()
    const { forward, device } = desktop([stub(method)], {
      holdsPageAnswer: () => true,
      localStagedFilePaths: () => ({
        refused: { code: 'invalid_argument', message: 'Only files staged for the page' }
      })
    })

    const reply = await device('Laptop').call(method, {
      ...params,
      files: ['/mnt/c/Windows/System32/config/SAM']
    })
    expect(reply).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(handler).not.toHaveBeenCalled()
    expect(forward).not.toHaveBeenCalled()
  }
)
