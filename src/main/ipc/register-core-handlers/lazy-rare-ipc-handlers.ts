import type { AgentHookConsentGlobalSettings } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-switch'
import type { registerAgentHookConsentHandlers } from '../agent-hook-consent'
import type { AgentHookConsentStore } from '../../agent-hooks/installation/agent-hook-consent-service'
import type { Store } from '../../persistence/loading-store/store'
import { registerLazyIpcHandleGroup, type IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export const NOTEBOOK_IPC_CHANNELS = [
  'notebook:listPythonEnvironments',
  'notebook:describePython',
  'notebook:startKernel',
  'notebook:installIpykernel',
  'notebook:createVenv',
  'notebook:execute',
  'notebook:interrupt',
  'notebook:shutdownKernel'
] as const

export const PET_IPC_CHANNELS = [
  'pet:import',
  'pet:importPetBundle',
  'pet:read',
  'pet:delete'
] as const

export const ORCA_UNINSTALL_IPC_CHANNELS = [
  'orcaUninstall:getPlan',
  'orcaUninstall:commitPlan',
  'orcaUninstall:runStep',
  'orcaUninstall:finish'
] as const

export const BITBUCKET_IPC_CHANNELS = [
  'bitbucket:connect',
  'bitbucket:disconnect',
  'bitbucket:status'
] as const

export const EXPORT_IPC_CHANNELS = ['export:html-to-pdf'] as const
export const FEEDBACK_IPC_CHANNELS = ['feedback:submit'] as const
export const LINK_PREVIEW_IPC_CHANNELS = ['linkPreview:get'] as const

export const AGENT_HOOK_CONSENT_IPC_CHANNELS = [
  'agentHookConsent:offer',
  'agentHookConsent:read',
  'agentHookConsent:answer'
] as const

type ConsentHandlerModule = {
  registerAgentHookConsentHandlers: typeof registerAgentHookConsentHandlers
}

export function registerLazyAgentHookConsentHandlers(
  store: AgentHookConsentStore,
  options: {
    active?: boolean
    registrar?: IpcHandleRegistrar
    loadModule?: () => Promise<ConsentHandlerModule>
  } = {}
): void {
  const active = options.active ?? AGENT_HOOK_CONSENT_ACTIVE
  if (!active) {
    return
  }
  registerLazyIpcHandleGroup(
    AGENT_HOOK_CONSENT_IPC_CHANNELS,
    async (ipc) => {
      try {
        const mod = await (options.loadModule?.() ??
          // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
          (typeof ORCA_AGENT_HOOK_CONSENT_ACTIVE === 'undefined' || ORCA_AGENT_HOOK_CONSENT_ACTIVE
            ? import('../agent-hook-consent')
            : Promise.reject(new Error('Agent hook consent is inactive'))))
        mod.registerAgentHookConsentHandlers(
          store,
          ipc,
          options.active === undefined ? undefined : { active }
        )
      } catch (error) {
        try {
          // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
          const telemetry =
            typeof ORCA_AGENT_HOOK_CONSENT_ACTIVE === 'undefined' || ORCA_AGENT_HOOK_CONSENT_ACTIVE
              ? await import('../../agent-hooks/installation/agent-hook-consent-telemetry')
              : null
          let settings: AgentHookConsentGlobalSettings | null = null
          try {
            settings = store.getSettings()
          } catch {
            settings = null
          }
          telemetry?.recordAgentHookConsentError(settings, 'ipc', error, { active })
        } catch {
          // Telemetry is best effort; preserve the loader failure.
        }
        throw error
      }
    },
    options.registrar
  )
}

export function registerLazyRareIpcHandlers(store: Store): void {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  if (
    typeof ORCA_AGENT_HOOK_CONSENT_ACTIVE !== 'undefined'
      ? ORCA_AGENT_HOOK_CONSENT_ACTIVE
      : AGENT_HOOK_CONSENT_ACTIVE
  ) {
    registerLazyAgentHookConsentHandlers(store)
  }
  registerLazyIpcHandleGroup(ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaUninstallHandlers } = await import('../orca-uninstall')
    registerOrcaUninstallHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(BITBUCKET_IPC_CHANNELS, async (ipc) => {
    const { registerBitbucketHandlers } = await import('../source-control/bitbucket')
    registerBitbucketHandlers(ipc)
  })
  registerLazyIpcHandleGroup(FEEDBACK_IPC_CHANNELS, async (ipc) => {
    const { registerFeedbackHandlers } = await import('../feedback/feedback')
    registerFeedbackHandlers(ipc)
  })
  registerLazyIpcHandleGroup(EXPORT_IPC_CHANNELS, async (ipc) => {
    const { registerExportHandlers } = await import('../export')
    registerExportHandlers(ipc)
  })
  registerLazyIpcHandleGroup(NOTEBOOK_IPC_CHANNELS, async (ipc) => {
    const { registerNotebookHandlers } = await import('../notebook')
    registerNotebookHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(PET_IPC_CHANNELS, async (ipc) => {
    const { registerPetHandlers } = await import('../pets/pet')
    registerPetHandlers(ipc)
  })
  registerLazyIpcHandleGroup(LINK_PREVIEW_IPC_CHANNELS, async (ipc) => {
    const { registerLinkPreviewHandlers } = await import('../link-preview')
    registerLinkPreviewHandlers(ipc)
  })
}
