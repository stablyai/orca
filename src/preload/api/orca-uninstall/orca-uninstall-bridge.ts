import { ipcRenderer } from 'electron'
import type {
  OrcaUninstallCommitPlanResult,
  OrcaUninstallFinishAction,
  OrcaUninstallPlan,
  OrcaUninstallRunStepArgs
} from '../../../shared/uninstall/orca-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const orcaUninstallApi = {
  getPlan: (): Promise<OrcaUninstallPlan> => ipcRenderer.invoke('orcaUninstall:getPlan'),
  commitPlan: (planId: string): Promise<OrcaUninstallCommitPlanResult> =>
    ipcRenderer.invoke('orcaUninstall:commitPlan', planId),
  runStep: (args: OrcaUninstallRunStepArgs & { planId: string }): Promise<OrcaUninstallPlan> =>
    ipcRenderer.invoke('orcaUninstall:runStep', args),
  finish: (action: OrcaUninstallFinishAction, planId: string): Promise<OrcaUninstallPlan | null> =>
    ipcRenderer.invoke('orcaUninstall:finish', action, planId)
} satisfies PreloadApi['orcaUninstall']
