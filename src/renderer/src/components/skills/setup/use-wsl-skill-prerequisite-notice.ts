// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useCallback, useEffect, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'

type SkillPrerequisiteStatus = Awaited<ReturnType<typeof window.api.cli.getInstallStatus>>

export function useWslSkillPrerequisiteNotice({
  enabled,
  initiallyVisible,
  getPrerequisiteStatus,
  isPrerequisiteAvailable
}: {
  enabled: boolean
  initiallyVisible: boolean
  getPrerequisiteStatus?: () => Promise<SkillPrerequisiteStatus>
  isPrerequisiteAvailable: (status: SkillPrerequisiteStatus) => boolean
}): { visible: boolean; refresh: () => Promise<void> } {
  const [visible, setVisible] = useState(initiallyVisible)
  const mountedRef = useMountedRef()
  const readPrerequisiteStatus = useCallback(
    () => (getPrerequisiteStatus ?? window.api.cli.getInstallStatus)(),
    [getPrerequisiteStatus]
  )

  useEffect(() => {
    if (!enabled) {
      setVisible(false)
      return
    }
    let canceled = false
    const check = async (): Promise<void> => {
      try {
        const status = await readPrerequisiteStatus()
        if (!canceled) {
          setVisible(!isPrerequisiteAvailable(status))
        }
      } catch {
        if (!canceled) {
          setVisible(true)
        }
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      canceled = true
      window.removeEventListener('focus', check)
    }
  }, [enabled, isPrerequisiteAvailable, readPrerequisiteStatus])

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled) {
      return
    }
    try {
      const status = await readPrerequisiteStatus()
      if (mountedRef.current) {
        setVisible(!isPrerequisiteAvailable(status))
      }
    } catch {
      if (mountedRef.current) {
        setVisible(true)
      }
    }
  }, [enabled, isPrerequisiteAvailable, mountedRef, readPrerequisiteStatus])

  return { visible, refresh }
}
