import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslHostAddResult } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { addWslHostDistro } from '@/runtime/hosts/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import { wslHostSetupFailureToastOptions } from '@/runtime/hosts/wsl/wsl-host-setup-failure-actions'
import { runWslDistroAsHost } from '@/runtime/hosts/wsl/wsl-host-offer-actions'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { findWslHostForDistro } from './wsl-move-scope-rows'
import { shortWslFailureReason } from './wsl-failure-reason'

type Refusal = Extract<WslHostAddResult, { ok: false }>

/** Coded refusals already read well translated; uncoded ones are main's raw text, so shorten them. */
export function refusalReason(refusal: Refusal): string | null {
  return refusal.errorCode
    ? wslHostAddRefusalMessage(refusal)
    : shortWslFailureReason(refusal.message)
}

function moveFailedToastId(distro: string): string {
  return `wsl-bridge-move-failed:${distro.toLowerCase()}`
}

export function toastMoveFailed(distro: string, reason: string | null, refusal?: Refusal): void {
  toast.error(
    translate('wslMove.bridgePrompt.moveFailed', "Couldn't set up the {{distro}} host.", {
      distro
    }),
    // One toast per distro: a repeated click replaces it instead of stacking another.
    {
      id: moveFailedToastId(distro),
      description: reason ?? undefined,
      ...wslHostSetupFailureToastOptions(refusal)
    }
  )
}

/**
 * Opens the existing move for the distro; a distro with no host yet is added first, as the add
 * offer does. Every failure ends in one toast, so a click never does nothing visible.
 */
export async function moveWslBridgeDistro(
  distro: string,
  only?: Parameters<typeof openWslMoveDialogFor>[1]
): Promise<void> {
  toast.dismiss(moveFailedToastId(distro))
  try {
    if (!findWslHostForDistro(useAppStore.getState().runtimeEnvironments, distro)) {
      // The user's click is what may start it, as with the add-project offer's "Run as host".
      const refusal = await runWslDistroAsHost(distro, {
        readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
        updateSettings: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
        addWslHost: addWslHostDistro
      })
      if (refusal) {
        toastMoveFailed(distro, refusalReason(refusal), refusal)
        return
      }
    }
    openWslMoveDialogFor(distro, only)
  } catch (error) {
    toastMoveFailed(distro, shortWslFailureReason(errorMessage(error)))
  }
}
