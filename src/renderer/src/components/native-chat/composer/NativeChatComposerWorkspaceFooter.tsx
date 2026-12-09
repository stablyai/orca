import type * as C from './native-chat-composer-types'
import { NativeChatComposerDetails } from './controls/NativeChatComposerDetails'

type WorkspaceFooterProps = Pick<
  C.NativeChatComposerProps,
  'editSession' | 'launchPrompt' | 'terminalTabId' | 'structuredTransport' | 'isWorking'
>

export function composerWorkspaceFooter(props: WorkspaceFooterProps): React.JSX.Element {
  return <NativeChatComposerWorkspaceFooter {...props} />
}

export function NativeChatComposerWorkspaceFooter({
  editSession,
  launchPrompt,
  terminalTabId,
  structuredTransport,
  isWorking
}: WorkspaceFooterProps): React.JSX.Element | null {
  if (editSession || launchPrompt) {
    return null
  }
  return (
    <NativeChatComposerDetails
      terminalTabId={terminalTabId}
      structuredTransport={structuredTransport}
      isWorking={isWorking}
    />
  )
}
