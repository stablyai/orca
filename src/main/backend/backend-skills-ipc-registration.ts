import {
  SKILL_CLOUD_IPC_CHANNELS,
  SKILL_DELETE_IPC_CHANNELS,
  SKILLS_IPC_CHANNELS
} from '#shared/backend/backend-skills-ipc-channels'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { SkillIpcSender } from '../ipc/skills/skill-ipc-main-window'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup, resolveBackendSenderWindow } from './backend-core-ipc-host'

/** Main attaches a sender window only for a registered full-trust app window. */
const isFullTrustBackendSender = (sender: SkillIpcSender): boolean =>
  resolveBackendSenderWindow(sender) !== null

export function registerBackendSkillsIpcHandlers(options: {
  registrar: IpcHandleRegistrar
  runtime: OrcaRuntimeService
  store: Store
}): void {
  const { registrar, runtime, store } = options
  registerLazyBackendIpcGroup(registrar, SKILLS_IPC_CHANNELS, async (ipc) => {
    const [{ registerSkillsHandlers }, { withSkillIpcRegistrar }] = await Promise.all([
      import('../ipc/skills/skills'),
      import('../ipc/skills/skill-ipc-main-window')
    ])
    withSkillIpcRegistrar(ipc, isFullTrustBackendSender, () =>
      registerSkillsHandlers(store, runtime)
    )
  })
  registerLazyBackendIpcGroup(registrar, SKILL_CLOUD_IPC_CHANNELS, async (ipc) => {
    const [{ createSkillDiscovery }, { registerSkillCloudIpcHandlers }, { withSkillIpcRegistrar }] =
      await Promise.all([
        import('../ipc/skills/skills'),
        import('../ipc/skills/skill-cloud-ipc-handlers'),
        import('../ipc/skills/skill-ipc-main-window')
      ])
    const { discoverForUserAct } = createSkillDiscovery(store, runtime)
    withSkillIpcRegistrar(ipc, isFullTrustBackendSender, () =>
      registerSkillCloudIpcHandlers(runtime, discoverForUserAct)
    )
  })
  registerLazyBackendIpcGroup(registrar, SKILL_DELETE_IPC_CHANNELS, async (ipc) => {
    const [{ registerSkillDeleteIpcHandlers }, { withSkillIpcRegistrar }] = await Promise.all([
      import('../ipc/skill-delete/handlers'),
      import('../ipc/skills/skill-ipc-main-window')
    ])
    withSkillIpcRegistrar(ipc, isFullTrustBackendSender, () =>
      registerSkillDeleteIpcHandlers(store, runtime)
    )
  })
}
