import { translate } from '@/i18n/i18n'
import type { StructuredSessionRemovedWorkspaceKind } from '../../../../../shared/agent-session/view/open-structured-agent-session'

/** The open remedies' words, so labelled opens (the orchestration panel) say the same thing. */
export const structuredSessionOpenFeedbackText = {
  gone: () =>
    translate(
      'auto.lib.activateAiVaultStructuredSession.gone',
      'This chat is no longer on this host, so it cannot be reopened here.'
    ),
  hostCannotOpen: () =>
    translate(
      'auto.lib.activateAiVaultStructuredSession.hostCannotOpen',
      "This chat can't be reopened until Orca is updated."
    ),
  permissionDenied: () =>
    translate('auto.lib.activateAiVaultStructuredSession.permissionDenied', 'Permission denied.'),
  workspaceRemoved: (kind?: StructuredSessionRemovedWorkspaceKind) =>
    kind === 'folder'
      ? translate(
          'auto.lib.activateAiVaultStructuredSession.folderWorkspaceRemoved',
          'The folder workspace was removed.'
        )
      : kind === 'project'
        ? translate(
            'auto.lib.activateAiVaultStructuredSession.projectRemoved',
            'The project was removed from Orca.'
          )
        : translate(
            'auto.lib.activateAiVaultStructuredSession.worktreeDeleted',
            'The worktree was deleted.'
          ),
  notLocated: (agent?: string) =>
    agent
      ? translate(
          'auto.lib.activateAiVaultStructuredSession.notLocatedNamed',
          "Orca can't find where {{agent}} is running, so it can't open it.",
          { agent }
        )
      : translate(
          'auto.lib.activateAiVaultStructuredSession.notLocated',
          "Orca can't find where this agent is running, so it can't open it."
        )
}
