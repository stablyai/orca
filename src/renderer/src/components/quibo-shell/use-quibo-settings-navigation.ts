import { useCallback, useEffect, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import type { SettingsNavTarget } from '@/components/settings/navigation/settings-navigation-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { QuiboSectionId } from './quibo-shell-types'

export type QuiboOpenSettings = (pane?: SettingsNavTarget) => void

/** Opens Settings on a page, scoped to the selected computer. */
export function useQuiboSettingsNavigation(
  section: QuiboSectionId,
  target: RuntimeClientTarget,
  setSection: (section: QuiboSectionId) => void
): QuiboOpenSettings {
  // Why: the effect below also runs on entry, and must not replace the requested page.
  const paneRef = useRef<SettingsNavTarget>('general')
  useEffect(() => {
    if (section === 'settings') {
      appStoreActions.openSettingsTarget({
        pane: paneRef.current,
        repoId: null,
        hostScope: target
      })
    } else {
      paneRef.current = 'general'
    }
  }, [target, section])
  return useCallback(
    (pane = 'general') => {
      paneRef.current = pane
      appStoreActions.openSettingsTarget({ pane, repoId: null, hostScope: target })
      setSection('settings')
    },
    [target, setSection]
  )
}
