import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getWslHostServerFilesMissingLabel,
  getWslHostsTurnedOffLabel
} from '@/components/sidebar/host-admission/wsl/wsl-host-row-status'
import type { WslHostUnavailableReason } from '@/runtime/hosts/wsl/wsl-host-connect-gate'
import type { WslHostStatus } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { ERROR_TOAST_DURATION } from './repo-state'

/** The one "Failed to add project" toast; only a cancel adds nothing silently. */
export function showAddProjectFailure(description: string): void {
  toast.error(translate('auto.store.slices.repos.c6e022ddfc', 'Failed to add project'), {
    description,
    duration: ERROR_TOAST_DURATION
  })
}

function unavailableMessage(
  unavailable: WslHostUnavailableReason | null,
  status: Pick<WslHostStatus, 'removalPending'> | undefined
): string | null {
  if (unavailable === 'turned-off') {
    return getWslHostsTurnedOffLabel()
  }
  if (unavailable === 'server-files-missing') {
    return getWslHostServerFilesMissingLabel()
  }
  return status?.removalPending
    ? translate('auto.components.sidebar.wslHostRowStatus.removalPending', 'Removal didn’t finish')
    : null
}

/**
 * Brings a WSL host up for the user's Add folder; false once a toast told why it could not.
 * A runtime call's wake boots only a host Orca stopped idle; one stopped from outside
 * (`wsl --terminate`) stays parked or unconnected, so the click runs the user's Start. On a host
 * already connecting, main queues that Start behind the connect in flight, so it waits for it.
 */
export async function readyWslHostForAdd(args: {
  environmentId: string
  distro: string
  status: Pick<WslHostStatus, 'state' | 'removalPending'> | undefined
  unavailable: WslHostUnavailableReason | null
}): Promise<boolean> {
  const refusal = unavailableMessage(args.unavailable, args.status)
  if (refusal) {
    showAddProjectFailure(refusal)
    return false
  }
  if (args.status?.state === 'ready') {
    return true
  }
  const pending = toast.loading(
    translate('fileExplorer.root.startingDistro', 'Starting {{distro}}…', { distro: args.distro })
  )
  try {
    // Lazy: that module imports the store, which imports this one.
    const { startWslHostAndReloadProjects } =
      await import('@/runtime/hosts/wsl/wsl-host-user-start')
    // Start tells its own failure.
    return await startWslHostAndReloadProjects(args.environmentId)
  } finally {
    toast.dismiss(pending)
  }
}
