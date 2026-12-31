import { expect, it } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendSkillsIpcHandlers } from './backend-skills-ipc-registration'

it('runs skill changes only for a sender main identified as a full app window', async () => {
  const host = createBackendCoreIpcHost()
  registerBackendSkillsIpcHandlers({
    registrar: host.registrar,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both requests stop before the runtime or store is read.
    runtime: {} as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    store: {} as Store
  })
  const { signal } = new AbortController()
  for (const channel of ['skills:delete', 'skills:bundledExecute'] as const) {
    const call = { channel, args: [{}] }
    await expect(host.invoke({ ...call, senderId: 1 }, signal)).rejects.toThrow(
      'Unauthorized skill IPC sender'
    )
    await expect(
      host.invoke(
        { ...call, senderId: 2, senderWindow: { windowKey: 'main', kind: 'main' } },
        signal
      )
    ).rejects.toThrow('invalid_type')
  }
  host.dispose()
})
