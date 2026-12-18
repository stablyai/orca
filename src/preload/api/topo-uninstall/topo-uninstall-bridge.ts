import { ipcRenderer } from 'electron'
import type {
  TopoUninstallCommitPlanResult,
  TopoUninstallFinishAction,
  TopoUninstallPlan,
  TopoUninstallRunStepArgs,
  TopoUninstallStep
} from '../../../shared/uninstall/topo-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const topoUninstallApi = {
  getPlan: (): Promise<TopoUninstallPlan> => ipcRenderer.invoke('topoUninstall:getPlan'),
  commitPlan: async (planId, onProgress): Promise<TopoUninstallCommitPlanResult> => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      plan: TopoUninstallPlan,
      step: TopoUninstallStep
    ): void => {
      if (plan.planId === planId) {
        onProgress(plan, step)
      }
    }
    ipcRenderer.on('topoUninstall:progress', listener)
    try {
      return await ipcRenderer.invoke('topoUninstall:commitPlan', planId)
    } finally {
      ipcRenderer.removeListener('topoUninstall:progress', listener)
    }
  },
  runStep: (
    args: TopoUninstallRunStepArgs & { planId: string }
  ): Promise<TopoUninstallCommitPlanResult> => ipcRenderer.invoke('topoUninstall:runStep', args),
  finish: (action: TopoUninstallFinishAction, planId: string): Promise<TopoUninstallPlan | null> =>
    ipcRenderer.invoke('topoUninstall:finish', action, planId)
} satisfies PreloadApi['topoUninstall']
