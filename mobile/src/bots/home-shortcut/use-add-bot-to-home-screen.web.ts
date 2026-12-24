import { useEffect, useMemo, useState } from 'react'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { useNativeVerbs } from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { executionHostOfBotsKey } from '../core/host-bots-read'
import type { AddBotToHomeScreen } from './add-bot-to-home-screen-contract'

/** Null until the shell says its launcher pins shortcuts, and for good on iOS and older shells. */
export function useAddBotToHomeScreen(hostKey: string): AddBotToHomeScreen | null {
  const verbs = useNativeVerbs()
  const [supported, setSupported] = useState(false)
  useEffect(() => {
    if (!verbs.canPinHomeShortcuts) {
      return
    }
    let current = true
    void verbs.homeShortcutsSupported().then(
      (answer) => current && setSupported(answer),
      () => {}
    )
    return () => {
      current = false
    }
  }, [verbs])
  return useMemo(() => {
    if (!supported) {
      return null
    }
    const server = parseExecutionHostId(executionHostOfBotsKey(hostKey))
    const executionHost = server?.kind === 'runtime' ? server.id : undefined
    return async (botId) => {
      if (!(await verbs.pinBotToHome({ botId, ...(executionHost ? { executionHost } : {}) }))) {
        throw new Error('the launcher took no shortcut request')
      }
    }
  }, [supported, verbs, hostKey])
}
