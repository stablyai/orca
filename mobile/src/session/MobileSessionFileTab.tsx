import type { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileSessionController } from './use-mobile-session-controller'
import { FileReader } from '../files/session-documents/MobileSessionFileReader'
import { workspaceDraftRowKey } from '../drafts/durable-draft-rows'

export function MobileSessionFileTab({
  controller,
  tab,
  executionHost
}: {
  controller: MobileSessionController
  tab: NonNullable<MobileSessionController['activeFileTab']>
  executionHost: ReturnType<typeof useWorkspaceExecutionHost>
}) {
  const t = useMobileTranslation()
  const { hostId, worktreeId, client } = controller
  // Review notes are for working-tree diffs only.
  const fileTabTakesNotes = tab.diffSource === 'staged' || tab.diffSource === 'unstaged'
  return (
    <FileReader
      documentId={JSON.stringify([hostId, executionHost, worktreeId, tab.id])}
      client={client}
      worktreeId={worktreeId}
      doc={controller.fileDocs.get(tab.id)}
      title={tab.title || t('session.activeContent.fileTitle', 'File')}
      relativePath={tab.relativePath}
      language={tab.language}
      noteDraftKey={
        fileTabTakesNotes
          ? workspaceDraftRowKey(
              'fileNote',
              { hostId, executionHost, worktreeId },
              tab.relativePath
            )
          : undefined
      }
      diffCommentActions={
        fileTabTakesNotes
          ? {
              comments: controller.diffComments,
              sendingCommentIds: controller.sendingDiffCommentIds,
              busy: controller.diffCommentBusy,
              onAdd: controller.addDiffCommentForFile,
              onDelete: controller.deleteDiffCommentForFile,
              onCopyAll: controller.copyDiffCommentsToClipboard,
              onSendAll: controller.sendDiffCommentsToAgent
            }
          : undefined
      }
    />
  )
}
