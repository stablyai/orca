import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isWebClient } from '../components/sidebar/workspace-card/controller/worktree-card-model'
import { isWebRuntimeUnauthorizedError } from '../web/runtime/client/web-runtime-client-error'
import { relaunchFromStartupNotice } from './startup-relaunch'

// Credential refusals need their actionable translated reason; generic restore failure hides it.
export function isWebPairingRefusedAtStartup(error: unknown): error is Error {
  return isWebClient() && isWebRuntimeUnauthorizedError(error)
}

export function announceWebPairingRefusedAtStartup(error: Error): void {
  toast.error(translate('auto.startup.webPairingRefused.title', 'Quibo refused this browser'), {
    // The error already carries the reason-specific, translated guidance.
    description: error.message,
    duration: Infinity,
    dismissible: true,
    action: {
      label: translate('auto.startup.webPairingRefused.retry', 'Try again'),
      onClick: relaunchFromStartupNotice
    }
  })
}
