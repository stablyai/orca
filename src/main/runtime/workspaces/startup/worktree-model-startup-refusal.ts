import { OrchestrationError } from '../../orchestration/orchestration-error'

/** Worktree creation reads the model catalog before creating the checkout or its terminal. */
export class WorktreeModelStartupRefusal extends OrchestrationError {}
