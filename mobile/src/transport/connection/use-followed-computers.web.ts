import { useCallback } from 'react'
import { useAppScreenFocus } from '../../navigation/use-app-screen-focus.web'
import { useRpcClientContext } from './client-context.web'

/** Follows these computers' connections while the screen is in view. It never dials one the user disconnected. */
export function useFollowedComputers(hostIds: readonly string[]): void {
  const connections = useRpcClientContext()
  const key = hostIds.join('\n')
  useAppScreenFocus(
    useCallback(() => {
      const ids = key === '' ? [] : key.split('\n')
      const acquisition = {}
      ids.forEach((id) => connections.acquire(id, acquisition, undefined, true))
      return () => ids.forEach((id) => connections.release(id, acquisition))
    }, [connections, key])
  )
}
