// Where a server is on: every workspace (with ones added later), or only the ones ticked. The same
// choice Repository settings' switches edit on the desktop.
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Folder } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { McpListRow } from './mcp-list-row'
import type { PhoneMcpServer, PhoneMcpWorkspaces } from './mcp-server-operations'
import {
  ALL_MCP_WORKSPACES,
  isAllMcpWorkspaces,
  isMcpWorkspaceOn,
  mcpServerTitle,
  setMcpWorkspacesLater,
  toggleMcpWorkspace
} from './mcp-server-words'
import type { McpWorkspace } from './use-mcp-servers-data'
import { McpPageFrame } from './McpPageFrame'

export function MobileMcpWorkspacesPage(props: {
  server: PhoneMcpServer
  workspaces: readonly McpWorkspace[]
  workspacesLoaded: boolean
  online: boolean
  banner?: ReactNode
  onBack: () => void
  /** Settles once the host has the choice; writes made meanwhile follow it in order. `base` is
   *  the choice a tap edited; All, and a tick from All (only that one), send none: they set the
   *  whole choice. */
  onChange: (workspaces: PhoneMcpWorkspaces, base?: PhoneMcpWorkspaces) => Promise<void>
}) {
  const t = useMobileTranslation()
  // Taps build on the last one, not on the host's answer still on its way.
  const [draft, setDraft] = useState<PhoneMcpWorkspaces | null>(null)
  const writes = useRef(0)
  const chosen = draft ?? props.server.workspaces
  const choose = (next: PhoneMcpWorkspaces, base?: PhoneMcpWorkspaces) => {
    setDraft(next)
    const write = (writes.current += 1)
    void props.onChange(next, base).finally(() => write === writes.current && setDraft(null))
  }
  const knownKeys = useMemo(
    () => props.workspaces.map((workspace) => workspace.key),
    [props.workspaces]
  )
  const knownNames = useMemo(
    () =>
      props.workspacesLoaded
        ? new Map(props.workspaces.map((workspace) => [workspace.key, workspace.name]))
        : null,
    [props.workspaces, props.workspacesLoaded]
  )
  const all = isAllMcpWorkspaces(chosen, knownNames)
  const laterLabel = t('mcpServers.workspacesAddedLater', 'Workspaces added later')
  return (
    <McpPageFrame
      title={t('mcpServers.workspaces', 'Workspaces')}
      subtitle={mcpServerTitle(props.server)}
      banner={props.banner}
      onBack={props.onBack}
    >
      <ListSection first>
        <McpListRow
          title={t('mcpServers.allWorkspaces', 'All workspaces')}
          subtitle={t('mcpServers.includingLater', 'Including ones added later')}
          selected={all}
          role="radio"
          disabled={!props.online}
          onPress={() => {
            // Picking a new option ticks; re-tapping the picked one doesn't.
            if (!all) {
              triggerSelection()
            }
            choose(ALL_MCP_WORKSPACES)
          }}
        />
      </ListSection>
      {props.workspaces.length > 0 ? (
        <ListSection>
          {props.workspaces.map((workspace) => {
            const on = !all && isMcpWorkspaceOn(chosen, workspace.key)
            return (
              <McpListRow
                key={workspace.key}
                title={workspace.name}
                leading={{ kind: 'icon', icon: Folder }}
                selected={on}
                role="checkbox"
                disabled={!props.online}
                onPress={() => {
                  // A checkbox ticks both ways.
                  triggerSelection()
                  choose(
                    toggleMcpWorkspace(chosen, workspace.key, knownNames),
                    all ? undefined : chosen
                  )
                }}
              />
            )
          })}
        </ListSection>
      ) : null}
      <ListSection footer={t('mcpServers.appliesToNewNote', 'Changes apply to new sessions.')}>
        <ListRow
          title={laterLabel}
          // Flipping it writes out every known workspace's state; disabled before workspaces list.
          disabled={!props.online || !props.workspacesLoaded}
          toggle={{
            value: chosen.later,
            disabled: !props.online || !props.workspacesLoaded,
            onValueChange: (later) =>
              choose(setMcpWorkspacesLater(chosen, knownKeys, later), chosen)
          }}
        />
      </ListSection>
    </McpPageFrame>
  )
}
