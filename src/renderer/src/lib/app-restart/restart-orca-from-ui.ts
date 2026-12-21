import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

/**
 * Restarts Orca with a normal quit (flushes daemon checkpoints), toasting progress and failure.
 * `canReport` gates the failure path for callers that may have unmounted by then.
 */
export function restartOrcaFromUi(
  t: Translate,
  options: { canReport?: () => boolean; onFailed?: () => void } = {}
): void {
  toast.info(t('auto.components.sidebar.SidebarSettingsHelpMenu.5161eef55d', 'Restarting Quibo…'))
  void window.api.app.restart().catch((error) => {
    if (options.canReport && !options.canReport()) {
      return
    }
    options.onFailed?.()
    toast.error(
      t('auto.components.sidebar.SidebarSettingsHelpMenu.4e8f5710d3', "Couldn't restart Quibo."),
      { description: readIpcErrorDetail(error) }
    )
  })
}
