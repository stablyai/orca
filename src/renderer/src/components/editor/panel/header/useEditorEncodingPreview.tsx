import { useState, type RefObject } from 'react'
import { Languages } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isLocalPathOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { getWorkspaceFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import { EDITOR_ACTIONS_TRIGGER_ATTR } from '../../external-changes/reload-from-disk/EditorHeaderReloadControls'
import { isEditorReloadEligible } from '../../external-changes/reload-from-disk/editor-reload-tab-state'

const EditorEncodingPreviewDialog = lazyWithPreload(() => import('./EditorEncodingPreviewDialog'))
const OWNER_ROUTE_FIELDS = [...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS] as const

/** Mounts with the open menu, so an ordinary tab never subscribes or resolves its owner for it. */
function ViewWithEncodingMenuItem({
  file,
  onSelect
}: {
  file: OpenFile
  onSelect: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const blocked = useAppStoreFields(
    OWNER_ROUTE_FIELDS,
    (state) =>
      getConnectionIdForFileFromState(state, file.worktreeId, file.filePath) !== null ||
      isLocalPathOpenBlocked(
        getWorkspaceFileRevealOwner(state, file.worktreeId, {
          connectionId: file.externalSshTargetId,
          runtimeEnvironmentId: file.runtimeEnvironmentId
        })
      )
  )
  return blocked || isWebClientLocation() ? null : (
    <DropdownMenuItem onSelect={onSelect}>
      <Languages />
      {t('auto.components.editor.EditorPanelHeader.viewWithEncoding', 'View with Encoding…')}
    </DropdownMenuItem>
  )
}

/** The "…" menu's View with Encoding item and the dialog it opens, for local text source tabs. */
export function useEditorEncodingPreview(
  activeFile: OpenFile,
  isDiffSurface: boolean,
  headerRef: RefObject<HTMLDivElement | null>
): { menuItem: React.ReactNode; dialog: React.ReactNode } {
  const [openFileId, setOpenFileId] = useState<string | null>(null)
  if (openFileId && openFileId !== activeFile.id) {
    // Why: returning to the tab later must not reopen the dialog.
    setOpenFileId(null)
  }
  const available =
    activeFile.mode === 'edit' &&
    !isDiffSurface &&
    isEditorReloadEligible(activeFile) &&
    filePreviewForPath(activeFile.filePath) === null
  return {
    menuItem: available ? (
      <ViewWithEncodingMenuItem file={activeFile} onSelect={() => setOpenFileId(activeFile.id)} />
    ) : null,
    dialog: openFileId ? (
      <EditorEncodingPreviewDialog.WithFallback
        fallback={null}
        fileId={openFileId}
        onClose={() => setOpenFileId(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          headerRef.current?.querySelector<HTMLElement>(`[${EDITOR_ACTIONS_TRIGGER_ATTR}]`)?.focus()
        }}
      />
    ) : null
  }
}
