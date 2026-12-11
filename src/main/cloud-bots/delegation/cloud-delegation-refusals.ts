// What a refused delegation tells the caller to do next, by Sandbox Control's code.
import type { CloudDelegationError } from './cloud-delegation-client'
import type { DelegationSource } from './cloud-delegation-source'

export function refusalMessage(error: CloudDelegationError, source: DelegationSource): string {
  const tail = 'No effects were applied.'
  switch (error.code) {
    case 'ref_unreachable':
      return `Orca Cloud can't fetch commit ${source.commit.slice(0, 12)} from ${source.slug}. Push it to that repository (not a fork), or pass --base-branch with a branch that is on GitHub. ${tail}`
    case 'repo_not_accessible':
    case 'forbidden':
      return `Orca Cloud can't read ${source.slug} as you. Connect GitHub access for it in Orca Cloud, then delegate again. ${tail}`
    case 'capability_required':
    case 'team_required':
      return `Delegating to Orca Cloud isn't turned on for your team. An admin can turn on Orca Cloud bots, or run the worker on this computer. ${tail}`
    case 'entitlement':
    case 'budget':
      return `Your team's Orca Cloud plan can't start another worker now (${error.message}). ${tail}`
    case 'image_unsupported':
    case 'environment_has_secrets':
      return `Orca Cloud can't use the team's environment for ${source.slug}: ${error.message} ${tail}`
    default:
      return `Orca Cloud refused the worker (${error.code}): ${error.message} ${tail}`
  }
}
