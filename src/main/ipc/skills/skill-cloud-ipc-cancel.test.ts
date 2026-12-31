import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerSkillCloudIpcHandlers } from './skill-cloud-ipc-handlers'
import { withSkillIpcRegistrar } from './skill-ipc-main-window'

vi.mock('electron', () => ({ app: { getPath: () => '.' } }))

it.each([
  ['skills:installShare', { shareId: 'share' }],
  ['skills:installPackageVersion', { packageId: 'pkg' }],
  ['skills:installBundleShare', { shareId: 'share', selectedSkillIds: ['demo'] }],
  ['skills:installBundlePackageVersion', { packageId: 'pkg', selectedSkillIds: ['demo'] }]
] as const)('cancel during %s authorization prevents replacement', async (channel, source) => {
  const pending = Promise.withResolvers<AbortSignal>()
  const grant = Promise.withResolvers<unknown>()
  const hold = ({ signal }: { signal: AbortSignal }) => {
    pending.resolve(signal)
    return grant.promise
  }
  const runtime = {
    cancelSharedSkillInstall: () => false,
    skillInstallDestinationUsesSsh: async () => false,
    createSkillDownloadGrant: (_id: string, options: { signal: AbortSignal }) => hold(options),
    createSkillPackageVersionDownloadGrant: (
      _id: string,
      _version: string,
      options: { signal: AbortSignal }
    ) => hold(options)
  }
  const handlers = new Map<string, IpcHandleListener>()
  withSkillIpcRegistrar(
    { handle: (name, callback) => handlers.set(name, callback) },
    () => true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only authorization should run.
    () => registerSkillCloudIpcHandlers(runtime as unknown as OrcaRuntimeService, vi.fn())
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: suppress progress for a closed sender.
  const event = { sender: { isDestroyed: () => true } } as unknown as IpcMainInvokeEvent
  const operationId = 'replace'
  const result = handlers.get(channel)!(event, {
    ...source,
    operationId,
    versionId: 'v2',
    destination: { scope: 'global' }
  })
  const signal = await pending.promise
  await handlers.get('skills:cancelInstall')!(event, { operationId })
  grant.resolve({ status: 'ok', value: { version: { versionId: 'v2' } } })
  expect(await result).toEqual({ status: 'cancelled' })
  expect(signal.aborted).toBe(true)
})
