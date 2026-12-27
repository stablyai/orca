// What a person can do when a WSL host's setup couldn't download Node.
import { toast, type ExternalToast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { openNodeDistMirrorSettings } from '@/ssh/node-dist-mirror-recovery'
import { nodeMirrorRecoveryLabel } from '@/ssh/ssh-host-node-download-copy'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'

export type WslHostSetupFailureAction = { id: 'copy' | 'mirror'; label: string; run: () => void }

type SetupFailure = Pick<Extract<WslHostAddResult, { ok: false }>, 'errorCode' | 'failureDetail'>

export function wslHostSetupFailureActions(
  { errorCode, failureDetail }: SetupFailure,
  t: Translate = translate
): WslHostSetupFailureAction[] {
  const actions: WslHostSetupFailureAction[] = []
  if (failureDetail) {
    actions.push({
      id: 'copy',
      label: t('settings.about.status.copyDetails', 'Copy details'),
      run: () => void copyFailureDetail(failureDetail)
    })
  }
  if (errorCode === 'nodeDownload' || errorCode === 'nodeDownloadMirrorTried') {
    actions.push({
      id: 'mirror',
      label: nodeMirrorRecoveryLabel('settings', t),
      run: openNodeDistMirrorSettings
    })
  }
  return actions
}

/**
 * Stays until dismissed when it holds something to act on. Every option is named, also when unused:
 * sonner merges a toast into the one with its id, which would keep the last failure's buttons.
 */
export function wslHostSetupFailureToastOptions(failure: SetupFailure = {}): ExternalToast {
  const actions = wslHostSetupFailureActions(failure)
  const copy = actions.find(({ id }) => id === 'copy')
  const mirror = actions.find(({ id }) => id === 'mirror')
  return {
    duration: copy || mirror ? Number.POSITIVE_INFINITY : undefined,
    classNames: copy || mirror ? TRAILING_ACTIONS_CLASS_NAMES : undefined,
    cancel: copy ? { label: copy.label, onClick: copy.run } : undefined,
    action: mirror ? { label: mirror.label, onClick: mirror.run } : undefined
  }
}

async function copyFailureDetail(detail: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(detail)
  } catch {
    toast.error(translate('settings.about.status.copyFailed', 'Could not copy details.'))
  }
}
