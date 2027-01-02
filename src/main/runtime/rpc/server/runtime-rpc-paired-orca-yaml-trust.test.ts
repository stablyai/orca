import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import {
  readUnattendedSetupTrustContext,
  resolveUnattendedSetupLaunch
} from '../../../workspace-hooks/effective-hook-config'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'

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
    resolveUnattendedSetupLaunch(
      repoA,
      undefined,
      readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
    )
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
    resolveUnattendedSetupLaunch(
      repoA,
      undefined,
      readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
    )
  ).toEqual({ decision: 'run' })
  expect(
    resolveUnattendedSetupLaunch(
      repoB,
      undefined,
      readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
    )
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
    resolveUnattendedSetupLaunch(
      repoA,
      undefined,
      readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
    )
  ).toEqual({ decision: 'skip', skippedUnapprovedSharedHooks: true })
  expect(
    resolveUnattendedSetupLaunch(
      repoB,
      undefined,
      readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
    )
  ).toEqual({ decision: 'run', approvedSetupHashes: ['abc123'] })
})
