import { useEffect } from 'react'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboShellState } from './use-quibo-shell-state'

/** Desktop notifications for Needs you, under the same switches as those for waiting agents. */
export function useQuiboNotices(
  { orgs, selectOrg, setSection }: QuiboShellState,
  closeTicket: () => void
): void {
  const notifications = useAppStoreKey('settings')?.notifications
  const enabled = notifications ? notifications.enabled && notifications.agentNeedsInput : null
  const whileFocused = notifications?.suppressWhenFocused === false

  useEffect(() => {
    if (enabled === null) {
      return
    }
    const configure = (): void =>
      void window.api?.quiboNotices?.configure({ enabled, whileFocused })
    configure()
    // Organisations are saved in the factory plugin's settings.
    return window.api?.plugins?.onSettingsChanged?.(({ pluginKey }) => {
      if (pluginKey === QUIBO_FACTORY_PLUGIN_KEY) {
        configure()
      }
    })
  }, [enabled, whileFocused])

  useEffect(
    () =>
      window.api?.quiboNotices?.onOpen(({ orgName }) => {
        closeTicket()
        // Another computer may be selected, without this organisation.
        if (orgs.some(({ name }) => name === orgName)) {
          selectOrg(orgName)
        }
        setSection('needs-you')
      }),
    [orgs, selectOrg, setSection, closeTicket]
  )
}
