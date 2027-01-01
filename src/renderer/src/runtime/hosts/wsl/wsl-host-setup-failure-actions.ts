// What a person can do when a WSL host's setup failed.
import { toast, type ExternalToast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { openNodeDistMirrorSettings } from '@/ssh/node-dist-mirror-recovery'
import { nodeMirrorRecoveryLabel } from '@/ssh/ssh-host-node-download-copy'
import type { WslHostAddRefusalCode } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'

type WslHostSetupFailureAction = { id: 'copy' | 'mirror'; label: string; run: () => void }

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

/** Only the user can change what these say. */
const NEEDS_USER: ReadonlySet<string> = new Set<WslHostAddRefusalCode>([
  'serverManagedOverSsh',
  'serverPairedByLink',
  'serverSavedHere'
])

/** Stays until dismissed when it holds something to act on. */
function failureToastOptions(failure: SetupFailure): ExternalToast {
  const actions = wslHostSetupFailureActions(failure)
  const copy = actions.find(({ id }) => id === 'copy')
  const mirror = actions.find(({ id }) => id === 'mirror')
  if (!copy && !mirror) {
    return failure.errorCode && NEEDS_USER.has(failure.errorCode)
      ? { duration: Number.POSITIVE_INFINITY }
      : {}
  }
  return {
    duration: Number.POSITIVE_INFINITY,
    classNames: TRAILING_ACTIONS_CLASS_NAMES,
    ...(copy ? { cancel: { label: copy.label, onClick: copy.run } } : {}),
    ...(mirror ? { action: { label: mirror.label, onClick: mirror.run } } : {})
  }
}

const shownFailures = new Map<string, string | number>()

/** Closes the last failure of `key` (a surface and distro), as a new try starts. */
export function dismissWslHostSetupFailure(key: string): void {
  const shown = shownFailures.get(key)
  if (shown !== undefined) {
    shownFailures.delete(key)
    toast.dismiss(shown)
  }
}

/** One failure per `key`. Never reuses its id: sonner drops a toast sent to one still animating out. */
export function toastWslHostSetupFailure(
  key: string,
  message: string,
  { description, failure = {} }: { description?: string; failure?: SetupFailure } = {}
): void {
  dismissWslHostSetupFailure(key)
  shownFailures.set(key, toast.error(message, { description, ...failureToastOptions(failure) }))
}

async function copyFailureDetail(detail: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(detail)
  } catch {
    toast.error(translate('settings.about.status.copyFailed', 'Could not copy details.'))
  }
}
