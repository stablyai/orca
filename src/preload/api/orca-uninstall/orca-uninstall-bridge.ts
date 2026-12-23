import { ipcRenderer } from 'electron'
import type {
  OrcaUninstallCommitPlanResult,
  OrcaUninstallFinishAction,
  OrcaUninstallPlan,
  OrcaUninstallRunStepArgs,
  OrcaUninstallStep
} from '../../../shared/uninstall/orca-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const orcaUninstallApi = {
  getPlan: (): Promise<OrcaUninstallPlan> => ipcRenderer.invoke('orcaUninstall:getPlan'),
  commitPlan: async (planId, onProgress): Promise<OrcaUninstallCommitPlanResult> => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      plan: OrcaUninstallPlan,
      step: OrcaUninstallStep
    ): void => {
      if (plan.planId === planId) {
        onProgress(plan, step)
      }
    }
    ipcRenderer.on('orcaUninstall:progress', listener)
    try {
      return await ipcRenderer.invoke('orcaUninstall:commitPlan', planId)
    } finally {
      ipcRenderer.removeListener('orcaUninstall:progress', listener)
    }
  },
  runStep: (
    args: OrcaUninstallRunStepArgs & { planId: string }
  ): Promise<OrcaUninstallCommitPlanResult> => ipcRenderer.invoke('orcaUninstall:runStep', args),
  finish: (action: OrcaUninstallFinishAction, planId: string): Promise<OrcaUninstallPlan | null> =>
    ipcRenderer.invoke('orcaUninstall:finish', action, planId)
} satisfies PreloadApi['orcaUninstall']
