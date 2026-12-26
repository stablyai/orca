import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** Flags naming something on this computer, refused beside --on before any effect. */
export function refuseLocalOnlyFlagsWithOn(params: {
  account?: string
  origin?: unknown
  on?: string
}): void {
  // `--account` names an account on this computer; a remote server keeps its own accounts.
  if (params.account && params.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--account can't be combined with --on: it names a Claude account saved on this computer. No effects were applied.",
      { effectsApplied: false }
    )
  }
  if (params.origin !== undefined && params.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
}
