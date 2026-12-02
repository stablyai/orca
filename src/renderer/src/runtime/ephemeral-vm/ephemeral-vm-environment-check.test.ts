import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { gateVmCreateOnEnvironmentCheck } from './ephemeral-vm-environment-check'

it('lets a dismissed VM create exit while the Git-access capability probe is pending', async () => {
  const creationId = 'dismissed-build'
  const environmentId = 'fresh-vm'
  const status = Promise.withResolvers<never>()
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call: () => status.promise } } })
  vi.useFakeTimers()
  const store = useAppStore.getState()
  store.beginPendingWorktreeCreation({
    creationId,
    phase: 'provisioning-vm',
    status: 'creating',
    startedAt: 1,
    indeterminate: false,
    loaderVisible: true,
    request: {
      agent: null,
      repoId: 'repo',
      name: 'VM workspace',
      setupDecision: 'skip',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
  })

  const gate = gateVmCreateOnEnvironmentCheck(creationId, environmentId, '/project', 'none')
  let verdict: boolean | undefined
  void gate.then((result) => {
    verdict = result
  })
  try {
    store.removePendingWorktreeCreation(creationId)
    await vi.advanceTimersByTimeAsync(0)
    expect(verdict).toBe(false)
  } finally {
    status.reject(new Error('VM disconnected'))
    await gate
    clearRuntimeCompatibilityCache(environmentId)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
