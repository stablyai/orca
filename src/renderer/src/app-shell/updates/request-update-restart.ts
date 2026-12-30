import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { QuitAndInstallAdmission } from '#shared/updater/update-status-types'

export async function requestUpdateRestart(): Promise<QuitAndInstallAdmission> {
  const admission = await window.api.updater.quitAndInstall()
  if (!admission.accepted && admission.reason === 'cli-update') {
    toast.info(translate('updates.ready.cliBusy', 'Waiting for local agent CLI update to finish'))
  }
  return admission
}
