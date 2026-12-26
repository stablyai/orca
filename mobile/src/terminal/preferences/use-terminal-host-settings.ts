import { useEffect, useState } from 'react'
import { hostReadClient } from '../../query/host-read-client'
import { readHostSettingsReply } from '../../query/host-settings-query'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import type { TerminalHostSettings } from '../webview/terminal-webview-messages'
import { terminalHostSettingsRead } from './terminal-host-settings'

/** The host's terminal preferences, through the shared settings.get cache instead of a standalone RPC. */
export function useTerminalHostSettings({ connection }: Pick<MobileSessionGroups, 'connection'>) {
  const { client, connState } = connection
  const [terminalHostSettings, setTerminalHostSettings] = useState<TerminalHostSettings>()
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    void readHostSettingsReply(hostReadClient(client))
      .then((res) => {
        const read = terminalHostSettingsRead.interpret(res)
        if (!stale && read.accepted) {
          setTerminalHostSettings((c) =>
            c?.scrollbackRows === read.value.scrollbackRows &&
            c.wordSeparator === read.value.wordSeparator &&
            c.scrollOnUserInput === read.value.scrollOnUserInput
              ? c
              : read.value
          )
        }
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [client, connState])
  return {
    terminalHostSettings,
    terminalScrollOnUserInput: terminalHostSettings?.scrollOnUserInput !== false
  }
}
