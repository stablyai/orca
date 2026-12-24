import { useThreadLocation } from './ThreadWorkspacePicker'
import { memo, useMemo, useLayoutEffect, type RefObject, type ComponentProps } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
): React.JSX.Element | null {
  const shown = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerDetails === true
  )
  return shown ? <NativeChatComposerWorkspace {...props} /> : null
})

// 其他编辑器没有入口资格，目标模式和运行中的会话保留原样。
export function useWorkspaceFooter({
  terminalTabId,
  structuredTransport,
  isWorking,
  newThreadSessionId,
  hidden,
  blocked
}: WorkspaceProps & { newThreadSessionId?: string; hidden: boolean; blocked: boolean }) {
  const workspace = useWorkspaceProps(terminalTabId, structuredTransport, isWorking ?? false)
  const threadLocation = useThreadLocation(
    !isWorking && !hidden && !blocked ? newThreadSessionId : undefined,
    structuredTransport?.worktreeId
  )
  return hidden ? undefined : (
    <NativeChatComposerDetails {...workspace} threadLocation={threadLocation} />
  )
}

// 同步相邻面板的通知状态。
export function useComposerDockNotices(
  root: RefObject<HTMLDivElement | null>,
  hasNotices: boolean
) {
  useLayoutEffect(() => {
    const sibling = root.current?.parentElement
    if (sibling?.hasAttribute('data-native-chat-composer-dock-sibling')) {
      sibling.toggleAttribute('data-composer-has-notices', hasNotices)
    }
  }, [root, hasNotices])
  return hasNotices
}
