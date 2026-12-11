import { useRouter } from 'expo-router'
import { useMemo } from 'react'
import type { CloudWorkspace } from './cloud-control-plane-client'
import { useCloudEnrollment } from './use-cloud-workspaces'
import { useCloudHostIds } from './use-cloud-host-ids'

/** Connected paired hosts that are computers: cloud sandboxes pair too, but "New workspace" targets computers only. */
export function useConnectedDesktops<T extends { id: string }>(connectedHosts: readonly T[]): T[] {
  const cloudHostIds = useCloudHostIds(useCloudEnrollment())
  return useMemo(
    () => connectedHosts.filter((host) => !cloudHostIds.has(host.id)),
    [connectedHosts, cloudHostIds]
  )
}

/** Home feed's Orca Cloud section routes. */
export function useHomeCloudNavigation(): {
  onOpenCloudWorkspace: (workspace: CloudWorkspace) => void
  onNewCloudWorkspace: () => void
  onManageCloudAccess: () => void
} {
  const router = useRouter()
  return useMemo(
    () => ({
      onOpenCloudWorkspace: (workspace: CloudWorkspace) =>
        router.push({ pathname: '/cloud/[sandboxId]', params: { sandboxId: workspace.id } }),
      onNewCloudWorkspace: () => router.push('/cloud/new'),
      onManageCloudAccess: () => router.push('/cloud/access')
    }),
    [router]
  )
}
