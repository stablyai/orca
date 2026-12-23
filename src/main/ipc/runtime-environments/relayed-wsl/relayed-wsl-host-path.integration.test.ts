// Two real servers: this client's own control socket to a paired Windows desktop carries a call and
// a stream naming the desktop's WSL host, and the host answers them, not the desktop.
import '../../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { relayedWslExecutionHost } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { defineMethod, defineStreamingMethod } from '../../../runtime/rpc/core'
import { STATUS_METHODS } from '../../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../../runtime/rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { pair } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import {
  closeRelayedWslHostConnection,
  relayedWslHostConnection
} from './relayed-wsl-host-connection'
import { subscribeRelayedWslHost } from './relayed-wsl-host-calls'

// The host is the desktop's own WSL orcad, so it mints this client's runtime child.
vi.mock('../../../runtime/rpc/server/pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => true
}))

const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-wsl-path-app-'))
setAppEnvironment({
  getPath: () => userData,
  getAppPath: () => userData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

const TARGET = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl-ubuntu' }
const Answer = z.object({ answeredBy: z.string() })

function methodsFor(name: string) {
  return [
    ...STATUS_METHODS,
    ...PAIRING_METHODS,
    defineMethod({
      name: 'test.whoAnswers',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: () => ({ answeredBy: name })
    }),
    defineStreamingMethod({
      name: 'test.echoLane',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: async (_params, { registerBinaryStreamHandler, sendBinary, signal }, emit) => {
        registerBinaryStreamHandler!(5, (frame) => {
          sendBinary!(encodeTerminalStreamFrame({ ...frame, opcode: TerminalStreamOpcode.Output }))
        })
        emit({ answeredBy: name })
        await new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }))
      }
    }),
    defineStreamingMethod({
      name: 'test.watchWho',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: (_params, { signal }, emit) =>
        new Promise<void>((resolve) => {
          emit({ answeredBy: name })
          signal?.addEventListener('abort', () => resolve())
        })
    })
  ]
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function startServer(name: string) {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath: mkdtempSync(join(tmpdir(), `orca-relayed-wsl-path-${name}-`)),
    methods: methodsFor(name),
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  cleanups.push(() => server.stop())
  return server
}

async function clientOfDesktopRelayingToItsWslHost() {
  const host = await startServer('wsl-host')
  const desktop = await startServer('windows-desktop')
  const hostPairing = pair(host, 'runtime', 'Windows desktop')
  const openedForPerson: boolean[] = []
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    isOwnWslHost: async (environmentId) => environmentId === TARGET.hostEnvironmentId,
    resolve: async (environmentId, _method, _signal, _background, _audience, personAsked) => {
      openedForPerson.push(personAsked === true)
      return environmentId === TARGET.hostEnvironmentId
        ? { environmentId, fence: hostPairing.endpoint, pairing: hostPairing }
        : null
    },
    call: (_host, method, params) =>
      sendRemoteRuntimeRequestOnOwnSocket(
        pairedRuntimeConnectionFromOffer(hostPairing),
        method,
        params,
        5_000
      ),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  }
  desktop.setMobileDesktopRelayHosts(hosts)
  // A direct pairing, with no one-link switch on: the relay socket's channels are its own.
  const paired = pairedRuntimeConnectionFromOffer(pair(desktop, 'runtime', 'Laptop'))
  const client = relayedWslHostConnection('windows', paired)
  cleanups.push(() => closeRelayedWslHostConnection('windows'))
  return { client, paired, openedForPerson }
}

it('relays a call and a stream that name the WSL host, and runs the rest on the desktop', async () => {
  const { client, paired } = await clientOfDesktopRelayingToItsWslHost()
  const executionHost = relayedWslExecutionHost(TARGET)
  const status = await client.request('status.get', undefined, 5_000)
  expect(
    status.ok && z.object({ capabilities: z.array(z.string()) }).parse(status.result)
  ).toMatchObject({
    capabilities: expect.arrayContaining([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY])
  })

  const own = await client.request('test.whoAnswers', undefined, 5_000)
  expect(own.ok && Answer.parse(own.result).answeredBy).toBe('windows-desktop')
  const relayed = await client.request('test.whoAnswers', undefined, 10_000, { executionHost })
  expect(relayed.ok && Answer.parse(relayed.result).answeredBy).toBe('wsl-host')

  const streamed = Promise.withResolvers<string>()
  const watch = await subscribeRelayedWslHost(paired, 'windows', executionHost, {
    method: 'test.watchWho',
    params: undefined,
    timeoutMs: 10_000,
    callbacks: {
      onResponse: (response) => {
        if (response.ok) {
          streamed.resolve(Answer.parse(response.result).answeredBy)
        }
      },
      onError: (error) => streamed.reject(new Error(error.message))
    }
  })
  cleanups.push(() => watch.close())
  await expect(streamed.promise).resolves.toBe('wsl-host')
  // It rides a binary channel, the only route a relayed terminal's input has.
  expect(watch.sendRequest).toBeDefined()
})

it.each([
  ['a call', true],
  ['a call', false],
  ['a stream', true],
  ['a stream', false]
])('tells the desktop whether a person asked for %s: %s', async (kind, personAsked) => {
  const { client, paired, openedForPerson } = await clientOfDesktopRelayingToItsWslHost()
  const executionHost = relayedWslExecutionHost(TARGET)
  if (kind === 'a call') {
    await client.request('test.whoAnswers', undefined, 10_000, {
      executionHost,
      ...(personAsked ? { personAsked: true } : {})
    })
  } else {
    const answered = Promise.withResolvers<void>()
    const watch = await subscribeRelayedWslHost(paired, 'windows', executionHost, {
      method: 'test.watchWho',
      params: undefined,
      timeoutMs: 10_000,
      personAsked,
      callbacks: {
        onResponse: () => answered.resolve(),
        onError: (error) => answered.reject(new Error(error.message))
      }
    })
    cleanups.push(() => watch.close())
    await answered.promise
  }
  expect(openedForPerson).toEqual([personAsked])
})

it('carries a relayed terminal lane both ways on a direct pairing: input up, output back', async () => {
  const { paired } = await clientOfDesktopRelayingToItsWslHost()
  const executionHost = relayedWslExecutionHost(TARGET)
  const ready = Promise.withResolvers<void>()
  const output = Promise.withResolvers<Uint8Array>()
  const lane = await subscribeRelayedWslHost(paired, 'windows', executionHost, {
    method: 'test.echoLane',
    params: undefined,
    timeoutMs: 10_000,
    callbacks: {
      onResponse: () => ready.resolve(),
      onBinary: (bytes) => {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.opcode === TerminalStreamOpcode.Output) {
          output.resolve(frame.payload)
        }
      },
      onError: (error) => ready.reject(new Error(error.message))
    }
  })
  cleanups.push(() => lane.close())
  await ready.promise
  lane.sendBinary(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Input,
      streamId: 5,
      seq: 0,
      payload: Uint8Array.of(0x61)
    })
  )
  await expect(output.promise).resolves.toEqual(Uint8Array.of(0x61))
})
