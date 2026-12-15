import { useAppStore } from '@/store/index'

/** The server profile its latest page snapshot reports; null until then (Default). */
export function useServerBrowserPageProfileId(
  browserPageId: string,
  runtimeEnvironmentId?: string | null
): string | null {
  return useAppStore((s) => {
    const handle = s.remoteBrowserPageHandlesByPageId[browserPageId]
    if (runtimeEnvironmentId !== undefined && handle?.environmentId !== runtimeEnvironmentId) {
      return null
    }
    return handle?.browserProfileId ?? null
  })
}
