import { memo, useMemo, type ComponentProps } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { NativeChatModFooter } from '../../mod-panes/NativeChatModFooter'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'

type WorkspaceProps = ComponentProps<typeof NativeChatComposerWorkspace>

// Session updates replace the transport even when the workspace stays the same.
export function useWorkspaceProps(
  terminalTabId: string,
  transport: WorkspaceProps['structuredTransport'],
  isWorking: boolean
): WorkspaceProps {
  const structured = transport !== undefined
  const { worktreeId, runtimeEnvironmentId, pendingCreationId } = transport ?? {}
  return useMemo(
    () => ({
      terminalTabId,
      isWorking,
      structuredTransport: structured
        ? { worktreeId, runtimeEnvironmentId: runtimeEnvironmentId ?? null, pendingCreationId }
        : undefined
    }),
    [terminalTabId, isWorking, structured, worktreeId, runtimeEnvironmentId, pendingCreationId]
  )
}

export const NativeChatComposerDetails = memo(function NativeChatComposerDetails(
  props: WorkspaceProps
): React.JSX.Element {
  const shown = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerDetails === true
  )
  return (
    <NativeChatModFooter isWorking={props.isWorking}>
      {shown ? <NativeChatComposerWorkspace {...props} /> : null}
    </NativeChatModFooter>
  )
})
