import type { MobileSessionDocumentReadersModel } from '../../../files/session-documents/use-mobile-session-document-readers'

export type MobileSessionDiffCommentsScope = Pick<
  MobileSessionDocumentReadersModel,
  | 'worktreeId'
  | 'activeSessionTabIdRef'
  | 'isFloatingWorkspaceRoute'
  | 'client'
  | 'connState'
  | 'setDiffComments'
  | 'diffCommentsRef'
  | 'diffCommentBusy'
  | 'setDiffCommentBusy'
  | 'setPendingDiffNotesDelivery'
  | 'showToast'
>
