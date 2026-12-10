import { Suspense, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { InSettingsProvider } from './in-settings-context'

const Settings = lazy(() => import('../Settings'))

const SLOT_CLASS = 'flex min-h-0 min-w-0 flex-1 flex-col'

// Why one detached host: Settings renders into it once, and the host moves between the floating window and the
// full page, so switching modes keeps unsaved drafts instead of remounting Settings.
let host: HTMLDivElement | null = null

function settingsHost(): HTMLDivElement {
  if (!host) {
    host = document.createElement('div')
    host.className = SLOT_CLASS
  }
  return host
}

/** Where Settings shows; mount it before SettingsMount so the host is attached when Settings' effects run. */
export function SettingsSlot(): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const slot = ref.current
    const node = settingsHost()
    slot?.appendChild(node)
    // Moving the node can leave the click that switched modes selecting its text.
    const selection = window.getSelection()
    if (selection?.anchorNode && node.contains(selection.anchorNode)) {
      selection.removeAllRanges()
    }
    return () => {
      if (node.parentNode === slot) {
        slot?.removeChild(node)
      }
    }
  }, [])
  return <div ref={ref} className={SLOT_CLASS} />
}

/** Keeps Settings mounted while it is open, whichever slot currently shows it. */
export function SettingsMount(): React.JSX.Element | null {
  const t = useTranslate()
  const open = useAppStore((s) => s.settingsWindowOpen)
  if (!open) {
    return null
  }
  return createPortal(
    <Suspense fallback={null}>
      <RecoverableRenderErrorBoundary
        boundaryId="page.settings"
        surface="page"
        resetKey="settings"
        title={t('auto.App.b7a714db1e', 'This page hit an error.')}
        description={t(
          'auto.App.03a14f6b5b',
          'Retry the page or navigate to another Orca surface.'
        )}
      >
        <InSettingsProvider value>
          <Settings />
        </InSettingsProvider>
      </RecoverableRenderErrorBoundary>
    </Suspense>,
    settingsHost()
  )
}
