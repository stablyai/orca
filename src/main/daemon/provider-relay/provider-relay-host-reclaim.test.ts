/**
 * A2 daemon-side reclamation: an ended relay whose close could not prove its descendant tree
 * stays listed and retryable, and may hang with no app able to settle it (the #57697
 * daemon-instance-dead shape). Where the reaper can look at the process table once more and now
 * proves the tree is gone, the daemon settles the relay on its own, when an app event comes in
 * (a detach that leaves no one, or a new attach) — no fabricated upper bound: where the table
 * still can't prove it, the relay stays honestly retryable.
 */
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'
import type { ProviderRelayStream } from './provider-relay-attachment'
import { ProviderRelayCloseState } from './provider-relay-close-state'
import { ProviderRelayHost } from './provider-relay-host'

type ReprovingReaper = {
  verdict: DescendantTreeVerdict
  reaps: number
  capture: () => Promise<void>
  refresh: () => Promise<void>
  reap: () => Promise<DescendantTreeVerdict>
  /** Read-only re-verification: reprove consumes this, never reap. */
  reverify: () => Promise<DescendantTreeVerdict>
  readonly treeVerdict: DescendantTreeVerdict
  readonly forcedReapAttempted: boolean
}

function controllableReaper(initial: DescendantTreeVerdict): ReprovingReaper {
  const reaper: ReprovingReaper = {
    verdict: initial,
    reaps: 0,
    capture: async () => {},
    refresh: async () => {},
    reap: async () => {
      reaper.reaps += 1
      return 'exited'
    },
    reverify: async () => {
      reaper.reaps += 1
      return reaper.verdict
    },
    get treeVerdict(): DescendantTreeVerdict {
      return reaper.verdict
    },
    forcedReapAttempted: false
  }
  return reaper
}

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult,
  reaper: ReprovingReaper,
  options?: { keepStdoutOpenOnExit?: boolean }
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_990,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const exitListeners: ((exit: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  }) => void)[] = []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  } | null = null
  const exitDeferred = Promise.withResolvers<void>()
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    get lastCloseResult() {
      return lastCloseResult
    },
    get exitStatus() {
      return exitStatus
    },
    exitPromise: exitDeferred.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (
      listener: (exit: {
        code: number | null
        signal: NodeJS.Signals | null
        processless: boolean
      }) => void
    ) => {
      if (exitStatus) {
        listener(exitStatus)
      } else {
        exitListeners.push(listener)
      }
      return () => {
        const index = exitListeners.indexOf(listener)
        if (index !== -1) {
          exitListeners.splice(index, 1)
        }
      }
    },
    terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
    close: async () => {
      const result = nextCloseResult()
      lastCloseResult = result
      if (result.root === 'exited' && !exited) {
        exited = true
        exitStatus = { code: 0, signal: null, processless: false }
        if (!options?.keepStdoutOpenOnExit) {
          // A closed pipe's 'end' fires only while flowing; resume it before the EOF so the
          // relay's live path observes stdout ending, as it does when a real pipe closes.
          child.stdout.resume()
          child.stdout.end()
        }
        child.stderr.end()
        for (const listener of exitListeners) {
          listener(exitStatus)
        }
        exitDeferred.resolve()
      }
      return result
    },
    closeWriter: async () => nextCloseResult(),
    reap: async () => reaper.reap(),
    tree: reaper
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

async function settleWhen(predicate: () => boolean, timeoutMs = 2_000): Promise<boolean> {
  const startedAt = Date.now()
  for (;;) {
    if (predicate()) {
      return true
    }
    if (Date.now() - startedAt > timeoutMs) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('daemon-side reclamation of unproven ended relays', () => {
  let dir: string
  const hosts: ProviderRelayHost[] = []

  const createHost = (reaper: ReprovingReaper, closeResults: ProviderProcessCloseResult[]) => {
    const queue = [...closeResults]
    const events: string[] = []
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.288',
      entryPath: null,
      platform: 'linux',
      daemonInstance: 'reclaim-start',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: (event, details) => {
        events.push(`${event}:${details?.relayId ?? ''}`)
      },
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () =>
          fakeManagedProcess(() => queue.shift() ?? { root: 'exited', tree: 'exited' }, reaper),
        reaper: () => reaper
      })
    })
    hosts.push(host)
    return { host, events }
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-relay-reclaim-'))
  })

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.dispose()))
    await rm(dir, { recursive: true, force: true })
  })

  it('reclaims an unproven ended relay once the reaper table proves the tree, on detach', async () => {
    const reaper = controllableReaper('unverifiable')
    const { host, events } = createHost(reaper, [{ root: 'exited', tree: 'live' }])
    const chatKey = 'chat-reclaim'
    const spawned = await host.spawn(
      {
        command: '/usr/bin/claude',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      chatKey
    )
    expect(spawned).toHaveProperty('relayId')
    const relayId = (spawned as { relayId: string }).relayId

    const client = 'reclaim-client'
    const stream: ProviderRelayStream = { socket: new PassThrough() } as never
    await host.attach(client, stream, relayId, 0)
    // Close can't prove the descendants: the relay stays listed, retryable.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0]?.treeCloseUnproven).toBe(true)

    // The attached client still receives the exit (stdout EOF lands after the post-exit flush).
    expect(await settleWhen(() => host.list([relayId]).relays[0]?.exitDelivered === true)).toBe(
      true
    )

    // Time passes; the process table now proves the tree is gone. The app's last one detaches.
    reaper.verdict = 'exited'
    await host.detach(client, relayId)
    expect(await settleWhen(() => host.list([relayId]).relays.length === 0)).toBe(true)
    expect(reaper.reaps).toBe(1)
    expect(events).toContain('relay-reproved:'.concat(relayId))
  })

  it('keeps an unproven relay listed where the reaper table still cannot prove it', async () => {
    const reaper = controllableReaper('unverifiable')
    const { host } = createHost(reaper, [{ root: 'exited', tree: 'live' }])
    const chatKey = 'chat-reclaim-unverifiable'
    const spawned = await host.spawn(
      {
        command: '/usr/bin/claude',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      chatKey
    )
    const relayId = (spawned as { relayId: string }).relayId

    const client = 'reclaim-client'
    const stream: ProviderRelayStream = { socket: new PassThrough() } as never
    await host.attach(client, stream, relayId, 0)
    await host.close(relayId, undefined)
    await host.detach(client, relayId)

    // The reaper looked (once, on the detach) and still can't prove: nothing is invented.
    expect(reaper.reaps).toBe(1)
    expect(host.list([relayId]).relays[0]?.treeCloseUnproven).toBe(true)
  })

  it('reclaims on a fresh attach to an unproven relay, so a returned app settles it', async () => {
    const reaper = controllableReaper('unverifiable')
    const { host } = createHost(reaper, [{ root: 'exited', tree: 'live' }])
    const chatKey = 'chat-reclaim-attach'
    const spawned = await host.spawn(
      {
        command: '/usr/bin/claude',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      chatKey
    )
    const relayId = (spawned as { relayId: string }).relayId

    const client = 'first-client'
    await host.attach(client, { socket: new PassThrough() } as never, relayId, 0)
    await host.close(relayId, undefined)
    // The first client still receives the exit (stdout EOF after the post-exit flush).
    expect(await settleWhen(() => host.list([relayId]).relays[0]?.exitDelivered === true)).toBe(
      true
    )
    await host.detach(client, relayId)

    // The table proves it; the app comes back and attaches. The reclaim rides the attach: the
    // second client receives the recorded exit, and the relay leaves the listing on that event.
    reaper.verdict = 'exited'
    const second = await host.attach(
      'second-client',
      { socket: new PassThrough() } as never,
      relayId,
      0
    )
    expect(second.exit).not.toBeNull()
    expect(await settleWhen(() => host.list([relayId]).relays.length === 0)).toBe(true)
  })
})

describe('ProviderRelayCloseState positive treeCloseProven tracking', () => {
  it('omits treeCloseProven on natural exit without close and on selfExit with null tree', async () => {
    const state = new ProviderRelayCloseState()
    expect(state.listed.treeCloseProven).toBeUndefined()

    const selfExitManaged = {
      supervised: false,
      child: { writerPid: undefined, groupVerdict: undefined },
      close: async () => ({ root: 'exited' as const, tree: null, selfExit: true as const })
    }
    await state.close(
      true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close reads only these ManagedProviderProcess members.
      selfExitManaged as unknown as ManagedProviderProcess,
      undefined
    )
    expect(state.listed.treeCloseUnproven).toBeUndefined()
    expect(state.listed.treeCloseProven).toBeUndefined()
  })

  it('emits treeCloseProven only after explicit tree exit or reprove, and clears it if unproven', async () => {
    const state = new ProviderRelayCloseState()
    const exitedManaged = {
      supervised: false,
      child: { writerPid: undefined, groupVerdict: undefined },
      close: async () => ({ root: 'exited' as const, tree: 'exited' as const })
    }
    await state.close(
      true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close reads only these ManagedProviderProcess members.
      exitedManaged as unknown as ManagedProviderProcess,
      undefined
    )
    expect(state.listed.treeCloseProven).toBe(true)
    expect(state.listed.treeCloseUnproven).toBeUndefined()

    expect(state.proveTreeExited({ root: 'exited', tree: 'live' })).toBe(false)
    expect(state.listed.treeCloseUnproven).toBe(true)
    expect(state.listed.treeCloseProven).toBeUndefined()

    expect(state.settleReprovedTree()).toBe(true)
    expect(state.listed.treeCloseUnproven).toBeUndefined()
    expect(state.listed.treeCloseProven).toBe(true)
  })
})
