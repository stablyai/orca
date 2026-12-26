import type { DeferredPreparation } from './worktree-create-preparation-claim-registry'
import { startPreparation } from './worktree-create-preparation-pool'
import type { StartPreparationArgs } from './worktree-preparation-admission-intents'
import { wouldPreparationWorkStartDistro } from './worktree-preparation-stopped-distro'

/** Skipped while it would start a stopped distro; a later create still has the normal add path. */
export async function startPreparationUnlessDistroStopped(
  args: StartPreparationArgs,
  kind?: DeferredPreparation['kind']
): Promise<void> {
  if (!(await wouldPreparationWorkStartDistro(args.repoPath, args.options, args.workspaceRoot))) {
    await startPreparation(args, kind)
  }
}
