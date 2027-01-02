import { useEffect, useState } from 'react'
import { hostReadClient } from '../../query/host-read-client'
import { invalidateHostSettingsCache, readHostSettingsReply } from '../../query/host-settings-query'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { TerminalHostSettings } from '../webview/terminal-webview-messages'
import { terminalHostSettingsRead } from './terminal-host-settings'

const TERMINAL_HOST_SETTINGS_KEYS = new Set([
  'terminalScrollbackRows',
  'terminalWordSeparator',
  'terminalScrollOnUserInput'
])

/** The host's terminal preferences, through the shared settings.get cache instead of a standalone RPC. */
export function useTerminalHostSettings({ connection }: Pick<MobileSessionGroups, 'connection'>) {
  const { client, connState } = connection
  const [terminalHostSettings, setTerminalHostSettings] = useState<TerminalHostSettings>()
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    let started = 0
    let landed = 0
    const read = () => {
      const order = ++started
      void readHostSettingsReply(hostReadClient(client))
        .then((res) => {
          const parsed = terminalHostSettingsRead.interpret(res)
          if (!stale && order > landed && parsed.accepted) {
            landed = order
            setTerminalHostSettings((c) =>
              c?.scrollbackRows === parsed.value.scrollbackRows &&
              c.wordSeparator === parsed.value.wordSeparator &&
              c.scrollOnUserInput === parsed.value.scrollOnUserInput
                ? c
                : parsed.value
            )
          }
        })
        .catch(() => {})
    }
    read()
    const unsubscribe = subscribeSharedClientEvents(client, (event) => {
      if (event.type === 'ready') {
        // The stream was already live before the initial read went out.
        if (!('joined' in event)) {
          invalidateHostSettingsCache(client)
          read()
        }
        return
      }
      if (
        event.type === 'settingsChanged' &&
        (!Array.isArray(event.keys) ||
          event.keys.some((key) => TERMINAL_HOST_SETTINGS_KEYS.has(key)))
      ) {
        invalidateHostSettingsCache(client)
        read()
      }
    })
    return () => {
      stale = true
      unsubscribe()
    }
  }, [client, connState])
  return {
    terminalHostSettings,
    terminalScrollOnUserInput: terminalHostSettings?.scrollOnUserInput !== false
  }
}
