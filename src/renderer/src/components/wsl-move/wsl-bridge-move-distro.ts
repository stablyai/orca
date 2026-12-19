import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslHostAddResult } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { addWslHostDistro } from '../sidebar/host-admission/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '../sidebar/host-admission/wsl/wsl-host-failure-text'
import { runWslDistroAsHost } from '../sidebar/project-admission/host-selection/wsl-host-offer-actions'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { findWslHostForDistro } from './wsl-move-scope-rows'

const COMMAND_FAILED = /failed \(exit [^)]*\):\s*([\s\S]*)$/
const WSL_ERROR_CODE = /^([\s\S]*?)\s*Error code:\s*(\S+)\s*$/

/**
 * WSL's own short reason from main's failure text, e.g. "Catastrophic failure
 * (Wsl/Service/E_UNEXPECTED)". Null when only the command line is left: that is internal script text.
 */
export function shortWslFailureReason(message: string): string | null {
  const unwrapped = unwrapIpcErrorMessage(message) ?? message
  const output = (COMMAND_FAILED.exec(unwrapped)?.[1] ?? unwrapped).replace(/\s+/g, ' ').trim()
  const coded = WSL_ERROR_CODE.exec(output)
  const reason = coded ? `${coded[1].trim()} (${coded[2]})` : output
  return reason === '' || /Command "/.test(reason) ? null : sliceAtCodeUnitLimit(reason, 200)
}

type Refusal = Extract<WslHostAddResult, { ok: false }>

/** Coded refusals already read well translated; uncoded ones are main's raw text, so shorten them. */
function refusalReason(refusal: Refusal): string | null {
  return refusal.errorCode
    ? wslHostAddRefusalMessage(refusal)
    : shortWslFailureReason(refusal.message)
}

function toastMoveFailed(distro: string, reason: string | null): void {
  toast.error(
    translate('wslMove.bridgePrompt.moveFailed', "Couldn't set up the {{distro}} host.", {
      distro
    }),
    // One toast per distro: a repeated click replaces it instead of stacking another.
    { id: `wsl-bridge-move-failed:${distro.toLowerCase()}`, description: reason ?? undefined }
  )
}

/**
 * Opens the existing move for the distro; a distro with no host yet is added first, as the add
 * offer does. With WSL hosts off, the click turns them on: a move needs them. Every failure ends in
 * one toast, so a click never does nothing visible.
 */
export async function moveWslBridgeDistro(
  distro: string,
  only?: Parameters<typeof openWslMoveDialogFor>[1]
): Promise<void> {
  try {
    const state = useAppStore.getState()
    if (findWslHostForDistro(state.runtimeEnvironments, distro)) {
      if (!isWslHostsSettingOn(state.settings)) {
        await state.updateSettingsOrThrow({ experimentalWslHosts: true })
      }
    } else {
      // The user's click is what may start it, as with the add-project offer's "Run as host".
      const refusal = await runWslDistroAsHost(distro, {
        readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
        updateSettings: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
        addWslHost: addWslHostDistro
      })
      if (refusal) {
        toastMoveFailed(distro, refusalReason(refusal))
        return
      }
    }
    openWslMoveDialogFor(distro, only)
  } catch (error) {
    toastMoveFailed(
      distro,
      shortWslFailureReason(error instanceof Error ? error.message : String(error))
    )
  }
}
