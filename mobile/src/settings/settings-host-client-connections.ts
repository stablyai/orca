import { useCallback, useState } from 'react'
import { useAppScreenFocus } from '../navigation/use-app-screen-focus'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'

export function useFocusedSettingsHostClients(hostIds: string[]) {
  const [focused, setFocused] = useState(false)

  useAppScreenFocus(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )

  const clients = useAllHostClients(focused ? hostIds : [], {
    closeUnusedOnRelease: true
  })
  return { clients, focused }
}
