import type {
  TopoUninstallCommitPlanResult,
  TopoUninstallFinishAction,
  TopoUninstallPlan,
  TopoUninstallRunStepArgs,
  TopoUninstallStep
} from '../../../shared/uninstall/topo-uninstall-types'

export type TopoUninstallApi = {
  /** Reopening Settings replays the result of a completed cleanup. */
  getPlan: () => Promise<TopoUninstallPlan & { completed?: true }>
  /** Revalidate and run the entire confirmed plan, or ask to reconfirm. */
  commitPlan: (
    planId: string,
    onProgress: (plan: TopoUninstallPlan, step: TopoUninstallStep) => void
  ) => Promise<TopoUninstallCommitPlanResult>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (
    args: TopoUninstallRunStepArgs & { planId: string }
  ) => Promise<TopoUninstallCommitPlanResult>
  finish: (action: TopoUninstallFinishAction, planId: string) => Promise<TopoUninstallPlan | null>
}
