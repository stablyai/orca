import type { ComposerCardProps } from '@/hooks/useComposerState'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { NoProjectChoice } from './use-no-project-choice'

/** Off where there is only this machine to run on. */
export function startPageShowsHost(
  runOn: NoProjectChoice['runOn'],
  cardProps: ComposerCardProps
): boolean {
  if (runOn) {
    return runOn.needsChoice || runOn.options.length > 1 || runOn.hostId !== LOCAL_EXECUTION_HOST_ID
  }
  return (
    (cardProps.projectHostSetupOptions?.length ?? 0) > 1 ||
    Boolean(cardProps.ephemeralVmRecipes?.length) ||
    (cardProps.selectedRepoExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID
  )
}
