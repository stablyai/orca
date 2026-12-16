import {
  desktopPickResult,
  type DesktopPick
} from '../../../shared/plugins/workers/plugin-host-api-desktop'
import { hasMacOSComputerUseExecutable } from '../../computer/macos-native/macos-native-provider-paths'
import type { createDesktopPicker as createPicker } from '../../computer/sidecar-transport/sidecar-client'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { ReservedHostCall } from '../workers/host-api/plugin-host-method-bind'
import type { DesktopActivation } from './desktop-activation'

export function reserveSelection(
  requester: string,
  grant: DesktopActivation,
  signal: AbortSignal,
  recheck: () => Promise<unknown>,
  assertCurrent: () => void
): ReservedHostCall<DesktopPick> {
  let picker: ReturnType<typeof createPicker> | undefined
  return {
    execute: async () => {
      if (
        Number(process.getSystemVersion().split('.')[0]) < 14 ||
        !(await hasMacOSComputerUseExecutable())
      ) {
        throw new PluginHostCallError(
          'unavailable',
          'Desktop picking requires Orca Computer Use on macOS 14 or later'
        )
      }
      const { createDesktopPicker } =
        await import('../../computer/sidecar-transport/sidecar-client')
      await recheck()
      picker = createDesktopPicker(signal)
      try {
        return desktopPickResult.parse(await picker.pick(requester))
      } catch {
        if (signal.aborted) {
          return { kind: 'cancelled' }
        }
        throw new PluginHostCallError(
          'unavailable',
          'Desktop picker unavailable. Check Accessibility and Screen Recording permissions.'
        )
      }
    },
    discard: () => picker?.close(),
    cancelled: (result) => result.kind === 'cancelled',
    release: {
      async verify() {
        if (!(await picker?.permitted())) {
          throw new PluginHostCallError('not_permitted', 'Desktop picking permissions changed')
        }
        await recheck()
      },
      commit() {
        assertCurrent()
        picker?.close()
        grant.releasePick()
      }
    }
  }
}
