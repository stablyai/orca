import type {
  OrcaUninstallCommitPlanResult,
  OrcaUninstallFinishAction,
  OrcaUninstallPlan,
  OrcaUninstallRunStepArgs
} from '../../../shared/uninstall/orca-uninstall-types'

export type OrcaUninstallApi = {
  /** Read-only: what the cleanup would change on this machine. */
  getPlan: () => Promise<OrcaUninstallPlan>
  /** Fences new local terminals, revalidates destructive targets, and commits the confirmed plan or asks to reconfirm. */
  commitPlan: (planId: string) => Promise<OrcaUninstallCommitPlanResult>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (args: OrcaUninstallRunStepArgs & { planId: string }) => Promise<OrcaUninstallPlan>
  finish: (action: OrcaUninstallFinishAction, planId: string) => Promise<OrcaUninstallPlan | null>
}
