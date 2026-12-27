import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { aiVaultSessionDeleteTarget } from './ai-vault-session-deletability'

it('keeps the WSL delete target but follows only proven rotations of its paired machine', ({
  onTestFinished
}) => {
  const id = 'windows'
  const environmentId = 'relayed-wsl:windows:wsl%3Aubuntu'
  const row = { executionHostId: toRuntimeExecutionHostId(environmentId), hostPairingRevision: 10 }
  onTestFinished(() => replaceRuntimeEnvironmentRevisions([]))
  replaceRuntimeEnvironmentRevisions([{ id, createdAt: 10 }])
  replaceRuntimeEnvironmentRevisions([{ id, createdAt: 10, pairingRevision: 20 }], {
    retired: [],
    sameHost: [{ id, fromRevision: 10, toRevision: 20 }]
  })
  expect(aiVaultSessionDeleteTarget(row)).toEqual({ environmentId, pairingRevision: 20 })
  expect(
    aiVaultSessionDeleteTarget({ ...row, executionHostId: toRuntimeExecutionHostId(id) })
  ).toEqual({ environmentId: id, pairingRevision: 20 })
  expect(aiVaultSessionDeleteTarget({ executionHostId: 'local' })).toEqual({
    environmentId: null,
    pairingRevision: undefined
  })
  replaceRuntimeEnvironmentRevisions([{ id, createdAt: 30 }], { retired: [id], sameHost: [] })
  expect(aiVaultSessionDeleteTarget(row)).toEqual({ environmentId, pairingRevision: 10 })
})
