import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { Store } from '../../../persistence/loading-store/store'
import type { DurableProfileStateMutation } from '../../../persistence/loading-store/store-runtime-state'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import {
  readUnattendedSetupTrustContext,
  resolveUnattendedSetupLaunch
} from '../../../workspace-hooks/effective-hook-config'
import { executeSingleDurableMutation } from '../../../persistence/loading-store/profile-writing/durable-mutation-single'
import { ProfileStateWriterError } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
import {
  getCommittedStoreTrustedOrcaHooks,
  mutateStoreTrustedOrcaHooks
} from '../../client/mutate-trusted-orca-hooks'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function createTestRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  // Cleanups run in reverse: stop servers, release SQLite handles, then remove files on Windows.
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
    closeTestStores
  )
  return root
}

it('enforces person-only atomic orca.yaml hook trust mutations and blocks non-person self-approval', async () => {
  const root = createTestRoot('orca-paired-hooks-trust-')

  const store = createSqliteTestStore(Store, { dataFile: join(root, 'state.json') })
  const repoA = {
    id: 'repo-a',
    path: join(root, 'repo-a'),
    displayName: 'repo-a',
    badgeColor: '#3b82f6',
    addedAt: 1
  }
  const repoB = {
    id: 'repo-b',
    path: join(root, 'repo-b'),
    displayName: 'repo-b',
    badgeColor: '#10b981',
    addedAt: 2
  }
  store.addRepo(repoA)
  store.addRepo(repoB)

  const runtime = new OrcaRuntimeService(store)
  const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })

  const personOptions = {
    caller: { kind: 'paired-device' as const, deviceId: 'mac-1', scope: 'runtime' as const },
    clientKind: 'runtime' as const,
    clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  }
  const cliOptions = {
    caller: { kind: 'paired-device' as const, deviceId: 'cli-1', scope: 'runtime' as const },
    clientKind: 'runtime' as const,
    clientCapabilities: []
  }

  // Non-person callers (CLI/agents) cannot self-approve via ui.mutateOrcaHookTrust or ui.set.
  await expect(
    dispatcher.dispatch(
      {
        id: '1',
        authToken: 'test',
        method: 'ui.mutateOrcaHookTrust',
        params: { action: 'alwaysTrust', repoId: repoA.id }
      },
      cliOptions
    )
  ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

  await expect(
    dispatcher.dispatch(
      {
        id: '2',
        authToken: 'test',
        method: 'ui.set',
        params: { trustedOrcaHooks: { [repoA.id]: { all: { approvedAt: 1 } } } }
      },
      cliOptions
    )
  ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

  expect(
    resolveUnattendedSetupLaunch(repoA, undefined, readUnattendedSetupTrustContext(runtime))
  ).toEqual({ decision: 'skip', skippedUnapprovedSharedHooks: true })

  // Unsafe record keys are rejected at schema validation.
  await expect(
    dispatcher.dispatch(
      {
        id: '3',
        authToken: 'test',
        method: 'ui.mutateOrcaHookTrust',
        params: { action: 'alwaysTrust', repoId: '__proto__' }
      },
      personOptions
    )
  ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

  // Person callers atomically approve per-repo without clobbering sibling repos.
  await expect(
    dispatcher.dispatch(
      {
        id: '4',
        authToken: 'test',
        method: 'ui.mutateOrcaHookTrust',
        params: { action: 'alwaysTrust', repoId: repoA.id }
      },
      personOptions
    )
  ).resolves.toMatchObject({ ok: true })

  await expect(
    dispatcher.dispatch(
      {
        id: '5',
        authToken: 'test',
        method: 'ui.mutateOrcaHookTrust',
        params: { action: 'confirm', repoId: repoB.id, kind: 'setup', contentHash: 'abc123' }
      },
      personOptions
    )
  ).resolves.toMatchObject({ ok: true })

  expect(
    resolveUnattendedSetupLaunch(repoA, undefined, readUnattendedSetupTrustContext(runtime))
  ).toEqual({ decision: 'run' })
  expect(
    resolveUnattendedSetupLaunch(repoB, undefined, readUnattendedSetupTrustContext(runtime))
  ).toEqual({ decision: 'run', approvedSetupHashes: ['abc123'] })

  // Clearing repoA preserves repoB's approval.
  await expect(
    dispatcher.dispatch(
      {
        id: '6',
        authToken: 'test',
        method: 'ui.mutateOrcaHookTrust',
        params: { action: 'clear', repoId: repoA.id }
      },
      personOptions
    )
  ).resolves.toMatchObject({ ok: true })

  expect(
    resolveUnattendedSetupLaunch(repoA, undefined, readUnattendedSetupTrustContext(runtime))
  ).toEqual({ decision: 'skip', skippedUnapprovedSharedHooks: true })
  expect(
    resolveUnattendedSetupLaunch(repoB, undefined, readUnattendedSetupTrustContext(runtime))
  ).toEqual({ decision: 'run', approvedSetupHashes: ['abc123'] })
})

it('durably persists paired desktop ui.mutateOrcaHookTrust over WebSocket across restart and rolls back on disk failure', async () => {
  const root = createTestRoot('orca-paired-hooks-ws-e2e-')
  const dataFile = join(root, 'state.json')
  const repo = {
    id: 'repo-remote-1',
    path: join(root, 'repo-remote-1'),
    displayName: 'repo-remote-1',
    badgeColor: '#3b82f6',
    addedAt: 1
  }

  const startServer = async () => {
    const store = createSqliteTestStore(Store, { dataFile })
    if (!store.getRepo(repo.id)) {
      store.addRepo(repo)
      await store.flush()
    }
    const runtime = new OrcaRuntimeService(store)
    const server = new OrcaRuntimeRpcServer({
      runtime,
      methods: CLIENT_UI_METHODS,
      userDataPath: root,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Test Mac'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    const connection = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
    return { store, runtime, server, connection }
  }

  const first = await startServer()
  cleanups.push(async () => {
    await first.server.stop().catch(() => {})
  })

  expect(
    resolveUnattendedSetupLaunch(repo, undefined, readUnattendedSetupTrustContext(first.runtime))
  ).toEqual({ decision: 'skip', skippedUnapprovedSharedHooks: true })

  // Approve over real encrypted WebSocket; must flush durably without any manual store.flush().
  const response = await sendRemoteRuntimeRequestOnOwnSocket(
    first.connection,
    'ui.mutateOrcaHookTrust',
    { action: 'alwaysTrust', repoId: repo.id },
    5_000,
    undefined,
    undefined,
    undefined,
    ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  )
  expect(response.ok).toBe(true)

  // Mobile routes ui.mutateOrcaHookTrust consistently with ui.get and ui.set.
  expect(MOBILE_RPC_METHOD_ROUTES.get('ui.mutateOrcaHookTrust')).toBe(
    MOBILE_RPC_METHOD_ROUTES.get('ui.set')
  )
  let indeterminateUi: ReturnType<Store['getUI']> = { ...first.store.getUI(), trustedOrcaHooks: {} }
  const indeterminateRuntime = {
    profileStateAuthority: { asynchronous: true, assertWritable() {} },
    writeGeneration: 0,
    lastDurableWriteGeneration: 0,
    dirtyProfileStateDomains: new Set<string>()
  }
  const writeGate = Promise.withResolvers<boolean>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub for executeSingleDurableMutation unit probe.
  const writeContext = { runtime: indeterminateRuntime } as unknown as Parameters<
    typeof executeSingleDurableMutation
  >[0]
  const indeterminateStore = {
    getUI: () => indeterminateUi,
    updateUI: (patch: Partial<ReturnType<Store['getUI']>>) => {
      indeterminateUi = { ...indeterminateUi, ...patch }
    },
    runDurableMutation: <T>(mutate: () => DurableProfileStateMutation<T>) =>
      executeSingleDurableMutation<T>(writeContext, mutate, {
        runAdmittedCallback: (_phase, fn) => fn(),
        writeAsync: () => writeGate.promise
      })
  }
  const pendingApproval = mutateStoreTrustedOrcaHooks(indeterminateStore, {
    action: 'alwaysTrust',
    repoId: repo.id
  })
  // Uncommitted approval must stay invisible to unattended worker-start while disk write is in flight.
  expect(
    resolveUnattendedSetupLaunch(repo, undefined, {
      trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(indeterminateStore),
      repos: [repo]
    })
  ).toEqual({ decision: 'skip', skippedUnapprovedSharedHooks: true })
  writeGate.reject(
    new ProfileStateWriterError('writer-exited', 'simulated indeterminate', 'indeterminate')
  )
  await expect(pendingApproval).rejects.toThrow('simulated indeterminate')
  expect(indeterminateStore.getUI().trustedOrcaHooks).toEqual({})

  // Full restart against the same SQLite DB must still honor the committed approval.
  await first.server.stop()
  await closeTestStores()
  const second = await startServer()
  cleanups.push(async () => {
    await second.server.stop().catch(() => {})
  })
  expect(second.store.getUI().trustedOrcaHooks?.[repo.id]?.all).toBeDefined()
  expect(
    resolveUnattendedSetupLaunch(repo, undefined, readUnattendedSetupTrustContext(second.runtime))
  ).toEqual({ decision: 'run' })
})
