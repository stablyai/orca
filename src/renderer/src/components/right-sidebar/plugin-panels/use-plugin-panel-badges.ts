import { useEffect, useState } from 'react'
import type { PluginPanelBadges } from '#shared/plugins/contributions/plugin-panel-badge'

export function usePluginPanelBadges(): PluginPanelBadges {
  const [badges, setBadges] = useState<PluginPanelBadges>({})
  useEffect(() => {
    const plugins = window.api?.plugins
    if (!plugins?.panelBadgeState || !plugins.onPanelBadgesChanged) {
      return
    }
    // A push can overtake the initial read. Never resurrect an older badge.
    let awaitingSnapshot = true
    const unsubscribe = plugins.onPanelBadgesChanged((next) => {
      awaitingSnapshot = false
      setBadges(next)
    })
    void plugins
      .panelBadgeState()
      .then((snapshot) => {
        if (awaitingSnapshot) {
          setBadges(snapshot)
        }
      })
      .catch(() => undefined)
    return () => {
      awaitingSnapshot = false
      unsubscribe()
    }
  }, [])
  return badges
}
