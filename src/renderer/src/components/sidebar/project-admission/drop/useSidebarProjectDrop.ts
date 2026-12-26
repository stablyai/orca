import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from '@/store/shallow'
import { hasNativeFileDragTypes } from '../../../../../../shared/file-import/native-file-drop'
import {
  createOsFileDropSequence,
  useOsFileDropOwner
} from '@/lib/files/drop/use-os-file-drop-owner'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  getFocusedDropRuntimeId,
  getSidebarProjectDropAffordance,
  isSidebarProjectDropRefusedByFocus,
  resolveSidebarProjectDropPath,
  routeSidebarProjectDrop,
  type SidebarProjectDropRoute
} from '@/lib/files/drop/sidebar-project-drop'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { listWslHostWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { addOnThisComputerLabel } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import type { AppState } from '@/store/types'
import { resolveWslMappedDrivePath } from '../host-selection/wsl-mapped-drive-path'
import { runWithFinally } from '@/lib/run-with-finally'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

function getWslDropHosts(state: Pick<AppState, 'runtimeEnvironments' | 'settings'>) {
  return listWslHostWindowsPathAccess(
    state.runtimeEnvironments,
    isWslHostsSettingOn(state.settings)
  )
}

/** Routes a drop; a drive mapped to a host's distro share goes to that host, any other as before. */
export async function routeDroppedPath(path: string): Promise<SidebarProjectDropRoute> {
  const sharePath =
    getWslDropHosts(useAppStore.getState()).length > 0
      ? await resolveWslMappedDrivePath(path)
      : null
  // Why: re-read live state; a runtime can be focused while the drop is prepared.
  const state = useAppStore.getState()
  const routeArgs = {
    focusedRuntimeId: getFocusedDropRuntimeId(state.settings),
    wslHosts: getWslDropHosts(state)
  }
  const shareRoute = sharePath ? routeSidebarProjectDrop({ ...routeArgs, path: sharePath }) : null
  return shareRoute?.kind === 'wsl-host'
    ? shareRoute
    : routeSidebarProjectDrop({ ...routeArgs, path })
}

function refuseSidebarProjectDrop(route: SidebarProjectDropRoute): boolean {
  if (route.kind === 'windows-drive-on-wsl-host') {
    toast.error(
      translate(
        'auto.components.sidebar.useSidebarProjectDrop.windowsDriveOnWslHost',
        'Folders on a Windows drive stay on this computer, not in {{value0}}.',
        { value0: route.distro }
      ),
      {
        action: {
          label: addOnThisComputerLabel(),
          // No modal is open during a sidebar drop, so this toast can take the click.
          onClick: () =>
            useAppStore.getState().openModal('add-repo', { addOnThisComputerPath: route.path })
        },
        description: translate(
          'auto.components.sidebar.useSidebarProjectDrop.windowsDriveOnWslHostDescription',
          'Git in WSL is slow on Windows drives. Switch the host to this computer to add it, or drop a folder from \\\\wsl.localhost\\{{value0}}.',
          { value0: route.distro }
        )
      }
    )
    return true
  }
  if (route.kind === 'runtime-focused') {
    toast.error(
      translate(
        'auto.components.sidebar.useSidebarProjectDrop.849ef13dc0',
        'Local folder drops are unavailable for server runtimes.'
      ),
      {
        description: translate(
          'auto.components.sidebar.useSidebarProjectDrop.5ccb56c7be',
          'Use Add Project to enter a host path.'
        )
      }
    )
    return true
  }
  return false
}

type SidebarProjectDropHandlers = {
  onDragEnter: (event: React.DragEvent<HTMLElement>) => void
  onDragLeave: (event: React.DragEvent<HTMLElement>) => void
}

/** The sidebar owns OS folder drops and offers to add the dropped folder as a project. */
export function useSidebarProjectDrop(): {
  dropOwnerRef: (root: HTMLElement | null) => void
  dropHandlers: SidebarProjectDropHandlers
  affordance: ReturnType<typeof getSidebarProjectDropAffordance>
} {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const { focusedRuntimeId, runtimeEnvironments, wslHostsEnabled } = useAppStoreFields(
    ['settings', 'runtimeEnvironments'],
    useShallow((s) => {
      const focusedRuntimeId = getFocusedDropRuntimeId(s.settings)
      const wslHostsEnabled = isWslHostsSettingOn(s.settings)
      return {
        focusedRuntimeId,
        wslHostsEnabled,
        runtimeEnvironments: focusedRuntimeId && wslHostsEnabled ? s.runtimeEnvironments : null
      }
    })
  )
  const wslDropHosts = useMemo(
    () =>
      runtimeEnvironments ? listWslHostWindowsPathAccess(runtimeEnvironments, wslHostsEnabled) : [],
    [runtimeEnvironments, wslHostsEnabled]
  )
  const remoteRuntimeActive = isSidebarProjectDropRefusedByFocus(focusedRuntimeId, wslDropHosts)
  const [isDragOver, setIsDragOver] = useState(false)
  const [isHandlingDrop, setIsHandlingDrop] = useState(false)
  const handlingDropRef = useRef(false)
  const dragDepthRef = useRef(0)
  const mountedRef = useMountedRef()

  const clearDragState = useCallback(() => {
    dragDepthRef.current = 0
    setIsDragOver(false)
  }, [])

  useEffect(() => {
    document.addEventListener('drop', clearDragState, true)
    document.addEventListener('dragend', clearDragState, true)
    return () => {
      document.removeEventListener('drop', clearDragState, true)
      document.removeEventListener('dragend', clearDragState, true)
    }
  }, [clearDragState])

  const handleProjectDropPaths = useCallback(
    async (paths: readonly string[]) => {
      const pathResolution = resolveSidebarProjectDropPath(paths)
      if (pathResolution.status === 'empty') {
        return
      }
      if (pathResolution.status === 'multiple') {
        toast.warning(
          translate(
            'auto.components.sidebar.useSidebarProjectDrop.c0315153d1',
            'Drop one folder at a time.'
          )
        )
        return
      }
      // One drop at a time: the share lookup below can take a moment.
      if (handlingDropRef.current) {
        return
      }
      handlingDropRef.current = true
      setIsHandlingDrop(true)
      await runWithFinally(
        async () => {
          try {
            const route = await routeDroppedPath(pathResolution.path)
            if (!mountedRef.current || refuseSidebarProjectDrop(route)) {
              return
            }
            const stat = await window.api.fs.stat({
              filePath: pathResolution.path,
              access: userNamedFileAccess()
            })
            if (!mountedRef.current) {
              return
            }
            if (!stat.isDirectory) {
              toast.error(
                translate(
                  'auto.components.sidebar.useSidebarProjectDrop.451a4638db',
                  'Drop a folder to add it as a project.'
                )
              )
              return
            }
            openModal(
              'add-repo',
              route.kind === 'wsl-host'
                ? { droppedHostPath: { hostId: route.hostId, path: route.linuxPath } }
                : { droppedLocalPath: route.kind === 'local' ? route.path : pathResolution.path }
            )
          } catch (error) {
            if (mountedRef.current) {
              toast.error(
                translate(
                  'auto.components.sidebar.useSidebarProjectDrop.f34a286c0d',
                  'Could not add dropped folder.'
                ),
                {
                  description: readIpcErrorDetail(error) ?? String(error)
                }
              )
            }
          }
        },
        () => {
          handlingDropRef.current = false
          if (mountedRef.current) {
            setIsHandlingDrop(false)
          }
        }
      )
    },
    [mountedRef, openModal]
  )

  const ownerRef = useRef<HTMLElement | null>(null)
  const [sequence] = useState(createOsFileDropSequence)
  const dropOwnerRef = useOsFileDropOwner(ownerRef, {
    consumer: 'main-reader',
    sequence,
    // A remote runtime cannot add a local folder, so the drag shows "not allowed".
    canAccept: !remoteRuntimeActive,
    onDrop: async (prepared) => {
      for (const failure of prepared.failures) {
        const message = getNativeFileDropRejectionMessage(failure)
        toast.error(message.title, { description: message.description })
      }
      await handleProjectDropPaths(prepared.paths)
    }
  })

  const dropHandlers = useMemo<SidebarProjectDropHandlers>(
    () => ({
      onDragEnter: (event) => {
        if (!hasNativeFileDragTypes(event.dataTransfer.types)) {
          return
        }
        dragDepthRef.current += 1
        setIsDragOver(true)
      },
      onDragLeave: (event) => {
        if (!hasNativeFileDragTypes(event.dataTransfer.types)) {
          return
        }
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) {
          setIsDragOver(false)
        }
      }
    }),
    []
  )

  return {
    dropOwnerRef,
    dropHandlers,
    affordance: getSidebarProjectDropAffordance(
      {
        isDragOver,
        isHandlingDrop,
        remoteRuntimeActive,
        wslDropsOnly: focusedRuntimeId !== null && !remoteRuntimeActive
      },
      t
    )
  }
}
