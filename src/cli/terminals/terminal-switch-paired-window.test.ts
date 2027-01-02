import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '#shared/remote-runtime/host-store/runtime-environment-store-execution'
import type { RuntimeTerminalShow } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import { addEnvironmentFromPairingCode } from '../runtime/pairing/environments'

const PANE = { worktreeId: 'repo-1::/srv/app', tabId: 'tab-1', leafId: 'leaf-1' }
let userDataPath: string
let environmentId: string

beforeAll(() => {
  useInlineEnvironmentStoreForCli()
})

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-switch-window-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
  for (const name of ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']) {
    vi.stubEnv(name, '')
  }
  const saved = await addEnvironmentFromPairingCode(userDataPath, {
    name: 'other-mac',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:1',
      deviceToken: 'token',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64')
    })
  })
  environmentId = saved.id
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(userDataPath, { recursive: true, force: true })
  process.exitCode = undefined
})

afterAll(async () => {
  await closeAdmittedEnvironmentStore()
})

/** Switches to a terminal on a paired computer whose own window is open; returns which windows moved. */
async function switchPairedTerminal(options: {
  knownHere: boolean
  terminal?: Partial<RuntimeTerminalShow>
}) {
  const moved: string[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
    this: RuntimeClient,
    method,
    params
  ) {
    let result: unknown
    if (this.isRemote && method === 'terminal.show') {
      result = { terminal: { ...PANE, connected: true, ...options.terminal } }
    } else if (this.isRemote && method === 'terminal.focus') {
      moved.push('paired computer')
      result = { focus: { handle: 'term_1', ...PANE, navigated: true } }
    } else if (!this.isRemote && method === 'terminal.reveal') {
      expect(params).toEqual({ ...PANE, executionHostId: `runtime:${environmentId}` })
      if (options.knownHere) {
        moved.push('this computer')
      }
      result = { reveal: { navigated: options.knownHere } }
    } else {
      throw new Error(`unexpected ${method}`)
    }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await runCliMain(
    ['terminal', 'switch', '--environment', 'other-mac', '--terminal', 'term_1', '--json'],
    userDataPath
  )
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { focus: { handle: 'term_1', tabId: 'tab-1', navigated: true } }
  })
  return moved
}

it('moves the window in front of the caller, and the paired computer only as a fallback (#31073)', async () => {
  expect(await switchPairedTerminal({ knownHere: true })).toEqual(['this computer'])
  expect(await switchPairedTerminal({ knownHere: false })).toEqual(['paired computer'])
  // A pane whose process is not connected, as after a dropped SSH link, still has a tab to show.
  const linkDropped = { kind: 'unknown', reason: 'stop_unverified' } as const
  expect(
    await switchPairedTerminal({
      knownHere: true,
      terminal: { connected: false, exitCause: linkDropped }
    })
  ).toEqual(['this computer'])
  // A server up to v1.4.309 still names an exited terminal's closed tab, and must refuse it itself.
  const exited = { connected: false, exitCause: { kind: 'exited', exitCode: 0 } } as const
  expect(await switchPairedTerminal({ knownHere: true, terminal: exited })).toEqual([
    'paired computer'
  ])
  // A verdict means the server still holds the exited terminal's pane.
  expect(
    await switchPairedTerminal({ knownHere: true, terminal: { ...exited, verdict: 'exited' } })
  ).toEqual(['this computer'])
  // Only its own computer can give a tabless terminal a tab.
  expect(await switchPairedTerminal({ knownHere: true, terminal: { orphaned: true } })).toEqual([
    'paired computer'
  ])
  const pinned = {
    handle: 'term_1',
    tabId: 'tab-shared',
    leafId: 'leaf-1',
    ptyId: 'pty-1',
    worktreeId: 'repo-1::/srv/app',
    worktreePath: '/srv/app',
    branch: 'main',
    title: 'bash',
    connected: true,
    writable: true,
    lastOutputAt: null,
    preview: '',
    pinned: true
  }
  const secondPane = { ...pinned, handle: 'term_2', leafId: 'leaf-2', ptyId: 'pty-2' }
  const unpinned = { ...pinned, pinned: false }
  let listedTerminals: Record<string, unknown>[] = [pinned, secondPane]
  let showTerminal: Record<string, unknown> = pinned
  let showWasRemote = false
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
    this: RuntimeClient,
    method
  ) {
    if (method === 'terminal.show') {
      showWasRemote ||= this.isRemote
    }
    const result =
      method === 'terminal.list'
        ? { terminals: listedTerminals, totalCount: listedTerminals.length, truncated: false }
        : { terminal: showTerminal }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await runCliMain(['terminal', 'list', '--json'], userDataPath)
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { terminals: [{ pinned: true }, { pinned: true }] }
  })
  listedTerminals = [unpinned, { ...secondPane, pinned: false }]
  await runCliMain(['terminal', 'list', '--json'], userDataPath)
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { terminals: [{ pinned: false }, { pinned: false }] }
  })
  await runCliMain(['terminal', 'show', '--terminal', 'term_1', '--json'], userDataPath)
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { terminal: { pinned: true } }
  })
  await runCliMain(
    ['terminal', 'show', '--environment', 'other-mac', '--terminal', 'term_1', '--json'],
    userDataPath
  )
  expect(showWasRemote).toBe(true)
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { terminal: { pinned: true } }
  })

  showTerminal = { ...pinned, pinned: false }
  await runCliMain(['terminal', 'show', '--terminal', 'term_1', '--json'], userDataPath)
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { terminal: { pinned: false } }
  })
  const legacyTerminal: Record<string, unknown> = { ...pinned }
  delete legacyTerminal['pinned']
  showTerminal = legacyTerminal
  await runCliMain(['terminal', 'show', '--terminal', 'term_1', '--json'], userDataPath)
  const legacyOutput = JSON.parse(String(log.mock.lastCall?.[0]))
  expect(legacyOutput.result.terminal).not.toHaveProperty('pinned')
})

it('reveals a relayed WSL terminal on this machine without falling back to the headless WSL daemon', async () => {
  const relayedEnvironmentId = toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: environmentId,
    hostEnvironmentId: 'wsl:Ubuntu'
  })
  const moved: string[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
    this: RuntimeClient,
    method,
    params
  ) {
    let result: unknown
    if (this.isRemote && method === 'terminal.show') {
      result = { terminal: { ...PANE, connected: true } }
    } else if (this.isRemote && method === 'terminal.focus') {
      moved.push('headless wsl daemon')
      result = { focus: { handle: 'term_1', ...PANE, navigated: false } }
    } else if (!this.isRemote && method === 'terminal.reveal') {
      expect(params).toEqual({
        ...PANE,
        executionHostId: toRuntimeExecutionHostId(relayedEnvironmentId)
      })
      moved.push('this computer')
      result = { reveal: { navigated: true } }
    } else {
      throw new Error(`unexpected ${method}`)
    }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await runCliMain(
    ['terminal', 'switch', '--environment', relayedEnvironmentId, '--terminal', 'term_1', '--json'],
    userDataPath
  )
  expect(moved).toEqual(['this computer'])
  expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
    result: { focus: { handle: 'term_1', tabId: 'tab-1', navigated: true } }
  })
})
