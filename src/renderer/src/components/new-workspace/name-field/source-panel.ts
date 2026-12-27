import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

/** The start page's search for an issue, PR or branch, in a card of its own under the prompt box. */
export function isSourcePanelOpen(
  controller: Pick<
    SmartWorkspaceNameFieldController,
    'startPage' | 'selectedSource' | 'disabled' | 'open'
  >
): boolean {
  return Boolean(
    controller.startPage?.browsesSources &&
    controller.selectedSource === null &&
    !controller.disabled &&
    controller.open
  )
}
