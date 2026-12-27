import { useEffect, useState } from 'react'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { useFileOwnerRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import {
  flushPendingEditorBuffer,
  hasPendingEditorBufferChange
} from '@/store/slices/editor/buffers/editor-pending-flush'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

function clean(id: string) {
  const state = useAppStore.getState()
  return (
    !state.strandedEditorDrafts?.[id]?.length &&
    !state.openFiles.some(
      (f) =>
        f.worktreeId === id &&
        (f.isDirty ||
          state.editorDrafts[f.id] !== undefined ||
          hasPendingEditorBufferChange(state, f.id))
    )
  )
}

// Closing a view can leave its dirty buffer in another tab. Revisit it after a save or discard.
function releaseWhenClean(id: string, environment: string | null, release: () => Promise<boolean>) {
  let running = false
  const check = async () => {
    if (running || !clean(id)) {
      return
    }
    running = true
    try {
      if (environment && !(await flushPureClientDesktopOverlays())) {
        return
      }
      if (clean(id) && (await release())) {
        stop()
      }
    } catch {
      console.warn('[editor] Draft release is unconfirmed. Cleanup remains blocked.')
    } finally {
      running = false
    }
  }
  const stop = subscribeAppStoreKeys(['editorDrafts', 'openFiles', 'strandedEditorDrafts'], () => {
    void check()
  })
  void check()
}

// Tickets belong to a particular mounted view. A late reply cannot enable its replacement.
export function useDraftHold(file: OpenFile | null): boolean {
  const api = window.api?.session
  const id = file?.worktreeId
  const fileId = file?.id
  const owner = useFileOwnerRuntimeTarget(id, file?.runtimeEnvironmentId)
  const environment = owner?.kind === 'environment' ? owner.environmentId : null
  const key =
    api?.beginEdit && id && fileId && !file?.readOnly
      ? JSON.stringify([id, environment, fileId])
      : null
  const [granted, setGranted] = useState<string | null>(null)
  useEffect(() => {
    if (!key || !fileId || !id || !api?.beginEdit) {
      return
    }
    let mounted = true
    const ticket = api.beginEdit(environment, id)
    void ticket.then(
      () => {
        if (mounted) {
          setGranted(key)
        }
      },
      () => {
        if (mounted) {
          setGranted(null)
        }
      }
    )
    return () => {
      mounted = false
      setGranted(null)
      flushPendingEditorBuffer(useAppStore.getState(), fileId)
      void ticket
        .then((value) => {
          if (value && api.endEdit) {
            releaseWhenClean(id, environment, () => api.endEdit!(value))
          }
        })
        .catch(() => {
          console.warn('[editor] Could not confirm draft release. Cleanup remains blocked.')
        })
    }
  }, [api, environment, id, fileId, key])
  return !key || (owner !== null && key === granted)
}
