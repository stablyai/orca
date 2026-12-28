import { toast } from 'sonner'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { translate } from '@/i18n/i18n'
import { subscribeWebRuntimeStatus, webRuntimeState } from './web-runtime-session'

const NOTICE_ID = 'web-new-build'

/** The hashed entry script names a build; null in dev, or for a page that is not Orca's. */
function entryScriptIn(html: string): string | null {
  return /\/assets\/web-index-[\w-]+\.js/.exec(html)?.[0] ?? null
}

function showNotice(reloadRefused = false): void {
  toast(translate('app.webNewBuild.title', 'Orca was updated'), {
    id: NOTICE_ID,
    description: reloadRefused
      ? translate(
          'app.webNewBuild.refused',
          'The page did not reload. Save or close files with unsaved changes, then try again.'
        )
      : translate(
          'app.webNewBuild.description',
          'This page still runs the old version until you reload it.'
        ),
    duration: Infinity,
    closeButton: true,
    action: {
      label: translate('app.webNewBuild.reload', 'Reload'),
      onClick: (event) => {
        event.preventDefault()
        // Resolves only when the page is still here: a browser can't back up unsaved text.
        void requestLazyChunkRecoveryReload(window).then(() => showNotice(true))
      }
    }
  })
}

/** Offer a reload when a reconnect finds that the server now serves another build than this page runs. */
export function startWebNewBuildNotice(): () => void {
  const running = entryScriptIn(document.documentElement.outerHTML)
  if (!running) {
    return () => {}
  }
  let checked: { client: unknown; epoch: number } | null = null
  const check = async (): Promise<void> => {
    const response = await fetch(window.location.pathname, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    })
    const served = response.ok ? entryScriptIn(await response.text()) : null
    // A proxy's sign-in page names no build and changes nothing.
    if (served === running) {
      toast.dismiss(NOTICE_ID)
    } else if (served) {
      showNotice()
    }
  }
  return subscribeWebRuntimeStatus((host) => {
    const client = webRuntimeState.activeClient
    if (!client || host.transport !== 'ready') {
      return
    }
    const epoch = client.connectionEpoch
    if (checked?.client === client && checked.epoch === epoch) {
      return
    }
    const isFirst = checked === null
    checked = { client, epoch }
    // An update restarts the server, so only a reconnect can leave this page behind.
    if (!isFirst) {
      void check().catch(() => {})
    }
  })
}
