import { useEffect, useState } from 'react'
import type { ContainerHostSupport } from '#shared/container-host/container-host-types'

/** `unsupported` until the main process answers. */
export function useContainerHostSupport(): ContainerHostSupport {
  const [support, setSupport] = useState<ContainerHostSupport>('unsupported')
  useEffect(() => {
    let current = true
    const read = (): void => {
      void window.api.containerHosts.support().then(
        (answer) => {
          if (current) {
            setSupport(answer)
          }
        },
        () => undefined
      )
    }
    read()
    // The user can come back from the installer of the tool.
    window.addEventListener('focus', read)
    return () => {
      current = false
      window.removeEventListener('focus', read)
    }
  }, [])
  return support
}
