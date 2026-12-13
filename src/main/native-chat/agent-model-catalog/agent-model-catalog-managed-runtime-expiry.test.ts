import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { ManagedRuntimeInstallation } from '../../node-runtime/managed-runtime-installation'
import type { ManagedRuntime, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import {
  FOLDERS,
  HOME,
  ids,
  listing,
  record
} from './agent-model-catalog-account-list-test-support'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore, type AgentModelCatalogProbe } from './agent-model-catalog-store'

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

function releasePin(version: string): { pin: ManagedRuntimePin; bytes: Buffer } {
  const bytes = Buffer.from(`#!/bin/sh\n# codex ${version}\n`)
  return {
    bytes,
    pin: {
      version,
      url: `https://downloads.invalid/codex-${version}`,
      archiveSha256: sha256(bytes),
      archiveBytes: bytes.length,
      format: 'file',
      members: [{ path: 'codex', sha256: sha256(bytes), bytes: bytes.length }]
    }
  }
}

const RELEASE = releasePin('0.177.3')

let dataDir: string

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'orca-catalog-managed-expiry-'))
})

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

function createInstallation(fetcher: Fetch): ManagedRuntimeInstallation {
  const runtime: ManagedRuntime = {
    label: 'Codex',
    root: (directory) => join(directory, 'agent-runtimes', 'codex'),
    pin: () => RELEASE.pin
  }
  return new ManagedRuntimeInstallation('codex', runtime, {
    dataDirectory: dataDir,
    program: 'cli',
    findExternal: async () => false,
    fence: (work) => work(),
    fetcher
  })
}

async function waitForSettled(installation: ManagedRuntimeInstallation) {
  await vi.waitFor(async () => {
    const phase = (await installation.status(false)).operation?.phase
    expect(['succeeded', 'failed', 'cancelled']).toContain(phase)
  })
  return installation.status(false)
}

function createCatalogFixture() {
  let codexModels = ['gpt-6.2-astra']
  let codexRuns = 0
  let claudeRuns = 0
  let codexGate: PromiseWithResolvers<void> | null = null

  const makeProbe = (agent: 'codex' | 'claude'): AgentModelCatalogProbe => {
    const runProbe = async () => {
      if (agent === 'codex') {
        codexRuns += 1
        await codexGate?.promise
        return listing(codexModels)
      }
      claudeRuns += 1
      return listing(['claude-opus-5-5'])
    }
    return Object.assign(runProbe, {
      // Constant identity and inputStamp ensure only scope retirement can trigger rediscovery.
      resolve: async (_home: unknown, cwd?: string) => ({
        identity: { command: `/managed/${agent}`, cwd },
        inputStamp: `constant-${agent}-stamp`,
        run: runProbe
      })
    })
  }

  const records = new Map([
    ['a', record('a', 'codex')],
    ['b', record('b', 'claude')]
  ])
  const store = new AgentModelCatalogStore({ now: () => 1_000 })
  const service = createAgentModelCatalogService({
    store,
    getConversation: (id) => {
      const saved = records.get(id)
      return saved ? agentSessionConversationView(saved) : undefined
    },
    getRecord: (id) => records.get(id),
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    recordWorkspacePath: async (saved) => FOLDERS[saved.sessionId] ?? null,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: {
      codex: makeProbe('codex'),
      claude: makeProbe('claude')
    }
  })

  return {
    store,
    service,
    setCodexModels: (models: string[]) => {
      codexModels = models
    },
    holdCodexProbe: () => {
      codexGate = Promise.withResolvers<void>()
      return () => {
        codexGate?.resolve()
        codexGate = null
      }
    },
    counts: () => ({ codexRuns, claudeRuns })
  }
}

it('retires only the updated agent catalog binding on succeeded install and remove', async () => {
  const fixture = createCatalogFixture()
  const installation = createInstallation(async () => new Response(new Uint8Array(RELEASE.bytes)))
  try {
    expect(
      ids(await fixture.service.read({ agent: 'codex', sessionId: 'a', waitForListing: true }))
    ).toEqual(['gpt-6.2-astra'])
    expect(
      ids(await fixture.service.read({ agent: 'claude', sessionId: 'b', waitForListing: true }))
    ).toEqual(['claude-opus-5-5'])
    expect(fixture.counts()).toEqual({ codexRuns: 1, claudeRuns: 1 })
    const claudeRevisionBefore = fixture.store.retirementRevision('claude')

    // Upgrade settles: next non-waiting read for codex must retire the old binding and start discovery.
    fixture.setCodexModels(['gpt-6.3-astra', 'gpt-6.2-astra'])
    installation.install()
    expect((await waitForSettled(installation)).operation?.phase).toBe('succeeded')

    const releaseCodexProbe = fixture.holdCodexProbe()
    void fixture.service.demand({ agent: 'codex', sessionId: 'a' })
    const immediateAfterInstall = await fixture.service.read({
      agent: 'codex',
      sessionId: 'a',
      waitForListing: false
    })
    expect(immediateAfterInstall.origin).toBe('unknown')
    expect(immediateAfterInstall.listingInProgress).toBe(true)

    releaseCodexProbe()
    expect(
      ids(await fixture.service.read({ agent: 'codex', sessionId: 'a', waitForListing: true }))
    ).toEqual(['gpt-6.3-astra', 'gpt-6.2-astra'])
    expect(fixture.counts()).toEqual({ codexRuns: 2, claudeRuns: 1 })

    // Sibling agent binding and cached listing stay intact.
    expect(fixture.store.retirementRevision('claude')).toBe(claudeRevisionBefore)
    void fixture.service.demand({ agent: 'claude', sessionId: 'b' })
    const claudeImmediate = await fixture.service.read({
      agent: 'claude',
      sessionId: 'b',
      waitForListing: false
    })
    expect(ids(claudeImmediate)).toEqual(['claude-opus-5-5'])
    expect(claudeImmediate.listingInProgress).toBeUndefined()
    expect(fixture.counts().claudeRuns).toBe(1)

    // Remove settle also retires codex's launch scopes without disturbing claude.
    fixture.setCodexModels(['gpt-6.2-astra'])
    installation.remove()
    expect((await waitForSettled(installation)).operation?.phase).toBe('succeeded')

    const releaseAfterRemove = fixture.holdCodexProbe()
    void fixture.service.demand({ agent: 'codex', sessionId: 'a' })
    const immediateAfterRemove = await fixture.service.read({
      agent: 'codex',
      sessionId: 'a',
      waitForListing: false
    })
    expect(immediateAfterRemove.origin).toBe('unknown')
    expect(immediateAfterRemove.listingInProgress).toBe(true)
    releaseAfterRemove()
    expect(
      ids(await fixture.service.read({ agent: 'codex', sessionId: 'a', waitForListing: true }))
    ).toEqual(['gpt-6.2-astra'])
    expect(fixture.counts()).toEqual({ codexRuns: 3, claudeRuns: 1 })
    expect(fixture.store.retirementRevision('claude')).toBe(claudeRevisionBefore)
  } finally {
    await fixture.service.stop()
  }
})

it('keeps healthy catalog bindings intact when a managed install fails or is cancelled', async () => {
  const fixture = createCatalogFixture()
  try {
    expect(
      ids(await fixture.service.read({ agent: 'codex', sessionId: 'a', waitForListing: true }))
    ).toEqual(['gpt-6.2-astra'])
    const codexRevisionBefore = fixture.store.retirementRevision('codex')

    // Failed install must not retire the healthy binding or trigger another probe.
    const failing = createInstallation(async () => new Response('denied', { status: 403 }))
    failing.install()
    expect((await waitForSettled(failing)).operation?.phase).toBe('failed')

    expect(fixture.store.retirementRevision('codex')).toBe(codexRevisionBefore)
    void fixture.service.demand({ agent: 'codex', sessionId: 'a' })
    const afterFailure = await fixture.service.read({
      agent: 'codex',
      sessionId: 'a',
      waitForListing: false
    })
    expect(ids(afterFailure)).toEqual(['gpt-6.2-astra'])
    expect(afterFailure.listingInProgress).toBeUndefined()
    expect(fixture.counts().codexRuns).toBe(1)

    // Cancelled install must also leave the healthy binding intact.
    const downloadStarted = Promise.withResolvers<void>()
    const cancelling = createInstallation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          downloadStarted.resolve()
          if (init?.signal?.aborted) {
            reject(init.signal.reason)
            return
          }
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
    )
    const op = cancelling.install()
    await downloadStarted.promise
    const cancelled = await cancelling.cancel(op.id)
    expect(cancelled?.phase).toBe('cancelled')

    expect(fixture.store.retirementRevision('codex')).toBe(codexRevisionBefore)
    void fixture.service.demand({ agent: 'codex', sessionId: 'a' })
    const afterCancel = await fixture.service.read({
      agent: 'codex',
      sessionId: 'a',
      waitForListing: false
    })
    expect(ids(afterCancel)).toEqual(['gpt-6.2-astra'])
    expect(afterCancel.listingInProgress).toBeUndefined()
    expect(fixture.counts().codexRuns).toBe(1)
  } finally {
    await fixture.service.stop()
  }
})
