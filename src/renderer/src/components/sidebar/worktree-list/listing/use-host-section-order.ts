import { useCallback, useMemo, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  mergeDraggedHostSectionOrder,
  orderHostSectionOptions
} from '../../../../../../shared/sidebar-list/hosts/host-section-order'
import type { SidebarHostOption } from '../controls/sidebar-host-options'

export function useHostSectionOrder(hostOptions: SidebarHostOption[]) {
  const workspaceHostOrder = useAppStoreKey('workspaceHostOrder')
  const { setWorkspaceHostOrder } = appStoreActions
  const orderedHostOptions = useMemo(
    () => orderHostSectionOptions(hostOptions, workspaceHostOrder),
    [hostOptions, workspaceHostOrder]
  )
  const [hostDragActive, setHostDragActive] = useState(false)
  const handleReorderHostSections = useCallback(
    (orderedVisibleHostIds: ExecutionHostId[]) =>
      setWorkspaceHostOrder(
        mergeDraggedHostSectionOrder(
          orderedVisibleHostIds,
          workspaceHostOrder,
          orderedHostOptions.map((host) => host.id)
        )
      ),
    [orderedHostOptions, setWorkspaceHostOrder, workspaceHostOrder]
  )
  return {
    workspaceHostOrder,
    orderedHostOptions,
    hostDragActive,
    setHostDragActive,
    handleReorderHostSections
  }
}
