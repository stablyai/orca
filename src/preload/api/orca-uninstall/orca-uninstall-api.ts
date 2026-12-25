import type {
  OrcaUninstallCommitPlanResult,
  OrcaUninstallFinishAction,
  OrcaUninstallPlan,
  OrcaUninstallRunStepArgs,
  OrcaUninstallStep
} from '../../../shared/uninstall/orca-uninstall-types'

export type OrcaUninstallApi = {
  /** Reopening Settings replays the result of a completed cleanup. */
  getPlan: () => Promise<OrcaUninstallPlan & { completed?: true }>
  /** Revalidate and run the entire confirmed plan, or ask to reconfirm. */
  commitPlan: (
    planId: string,
    onProgress: (plan: OrcaUninstallPlan, step: OrcaUninstallStep) => void
  ) => Promise<OrcaUninstallCommitPlanResult>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (
    args: OrcaUninstallRunStepArgs & { planId: string }
  ) => Promise<OrcaUninstallCommitPlanResult>
  finish: (action: OrcaUninstallFinishAction, planId: string) => Promise<OrcaUninstallPlan | null>
}
