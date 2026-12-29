import { toast } from 'sonner'
import {
  requestLazyChunkRecoveryReload,
  type LazyChunkRecoveryReloadOutcome
} from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { translate } from '@/i18n/i18n'
import { subscribeWebRuntimeStatus, webRuntimeState } from './web-runtime-session'

const NOTICE_ID = 'web-new-build'

/** The hashed entry script names a build; null in dev, or for a page that is not Orca's. */
function entryScriptIn(html: string): string | null {
  // Release builds name it web-<hash>.js, standalone web builds web-index-<hash>.js.
  return /<script[^>]*\ssrc="[^"]*(\/assets\/web-(?:index-)?[\w-]{8}\.js)"/.exec(html)?.[1] ?? null
}

function describeNotice(failedReload?: LazyChunkRecoveryReloadOutcome): string {
  switch (failedReload) {
    case undefined:
      return translate(
        'app.webNewBuild.description',
        'This page still runs the old version until you reload it.'
      )
    case 'checkpoint-refused':
    case 'unload-vetoed':
      return translate(
        'app.webNewBuild.refused',
        'The page did not reload. Save or close files with unsaved changes, then try again.'
      )
    case 'never-landed':
    case 'request-failed':
      return translate('app.webNewBuild.failed', 'The page did not reload. Try again.')
  }
}

function showNotice(
  reload: () => Promise<void>,
  failedReload?: LazyChunkRecoveryReloadOutcome
): void {
  toast(translate('app.webNewBuild.title', 'Orca was updated'), {
    id: NOTICE_ID,
    description: describeNotice(failedReload),
    duration: Infinity,
    closeButton: true,
    action: {
      label: translate('app.webNewBuild.reload', 'Reload'),
      onClick: (event) => {
        event.preventDefault()
        void reload()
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
  // A reconnect can replace the toast while the editor is still preparing the reload.
  let reloadPending = false
  let updateAvailable = false
  async function reload(): Promise<void> {
    if (reloadPending || !updateAvailable) {
      return
    }
    reloadPending = true
    try {
      const outcome = await requestLazyChunkRecoveryReload(window)
      if (updateAvailable) {
        showNotice(reload, outcome)
      }
    } finally {
      reloadPending = false
    }
  }

  let checked: { client: unknown; epoch: number } | null = null
  const check = async (reconnect: typeof checked): Promise<void> => {
    const response = await fetch(window.location.pathname, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    })
    const served = response.ok ? entryScriptIn(await response.text()) : null
    if (checked !== reconnect) {
      return
    }
    // A proxy's sign-in page names no build and changes nothing.
    if (!served) {
      return
    }
    updateAvailable = served !== running
    if (updateAvailable) {
      showNotice(reload)
    } else {
      toast.dismiss(NOTICE_ID)
    }
  }
  const unsubscribe = subscribeWebRuntimeStatus((host) => {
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
      void check(checked).catch(() => {})
    }
  })
  return () => {
    unsubscribe()
    checked = null
    if (updateAvailable) {
      updateAvailable = false
      toast.dismiss(NOTICE_ID)
    }
  }
}
