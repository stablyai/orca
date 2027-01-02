import {
  SKILL_CLOUD_IPC_CHANNELS,
  SKILL_DELETE_IPC_CHANNELS,
  SKILLS_IPC_CHANNELS
} from '#shared/backend/backend-skills-ipc-channels'
import { isFullTrustWindowSender } from '../../window/app-window-registry'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { withSkillIpcRegistrar } from './skill-ipc-main-window'

export function registerLazySkillsHandlers(store: Store, runtime?: OrcaRuntimeService): void {
  const channels = runtime ? SKILLS_IPC_CHANNELS : (['skills:discover'] as const)
  registerLazyIpcHandleGroup(channels, async (ipc) => {
    const { registerSkillsHandlers } = await import('./skills')
    withSkillIpcRegistrar(ipc, isFullTrustWindowSender, () =>
      registerSkillsHandlers(store, runtime)
    )
  })
  if (runtime) {
    registerLazyIpcHandleGroup(SKILL_CLOUD_IPC_CHANNELS, async (ipc) => {
      const [{ createSkillDiscovery }, { registerSkillCloudIpcHandlers }] = await Promise.all([
        import('./skills'),
        import('./skill-cloud-ipc-handlers')
      ])
      const { discoverForUserAct } = createSkillDiscovery(store, runtime)
      withSkillIpcRegistrar(ipc, isFullTrustWindowSender, () =>
        registerSkillCloudIpcHandlers(runtime, discoverForUserAct)
      )
    })
  }
}

export function registerLazySkillDeleteIpcHandlers(
  store: Store,
  runtime?: OrcaRuntimeService
): void {
  registerLazyIpcHandleGroup(SKILL_DELETE_IPC_CHANNELS, async (ipc) => {
    const { registerSkillDeleteIpcHandlers } = await import('../skill-delete/handlers')
    withSkillIpcRegistrar(ipc, isFullTrustWindowSender, () =>
      registerSkillDeleteIpcHandlers(store, runtime)
    )
  })
}
