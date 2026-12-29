import { useEffect, useState } from 'react'

/** False until the main process answers. */
export function useContainerHostsAvailable(): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let current = true
    void window.api.containerHosts.available().then(
      (answer) => {
        if (current) {
          setAvailable(answer)
        }
      },
      () => undefined
    )
    return () => {
      current = false
    }
  }, [])
  return available
}
