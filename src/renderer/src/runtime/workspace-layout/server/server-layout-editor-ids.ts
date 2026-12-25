// Re-export shared server <-> desktop editor ID helpers for renderer callers.

export {
  createDesktopEditorEntityIdResolver,
  desktopEditorEntityId,
  desktopEditorFile,
  desktopEditorViewFile,
  serverEditorEntityId,
  serverEditorFileId,
  serverEditorViewFile
} from '../../../../../shared/workspace-layout/published-layout/server-layout-ids'
