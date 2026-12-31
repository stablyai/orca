// Where a server is on: every workspace (with ones added later), or only the ones ticked. The same
// choice Repository settings' switches edit on the desktop.
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Folder } from 'lucide-react-native'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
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
  showBotsHint?: boolean
  online: boolean
  banner?: ReactNode
  onBack: () => void
  /** Settles once the host has the choice; writes made meanwhile follow it in order. `base` is
   *  the choice a tap edited; All, and a tick from All (only that one), send none: they set the
   *  whole choice. */
  onChange: (workspaces: PhoneMcpWorkspaces, base?: PhoneMcpWorkspaces) => Promise<void>
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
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
      <SettingsSection first>
        <ListRow
          title={t('mcpServers.allWorkspaces', 'All workspaces')}
          subtitle={t('mcpServers.includingLater', 'Including ones added later')}
          selected={all}
          accessibilityRole="radio"
          disabled={!props.online}
          onPress={() => choose(ALL_MCP_WORKSPACES)}
        />
      </SettingsSection>
      {props.workspaces.length > 0 ? (
        <SettingsSection separatorInset={LIST_LEADING_INSET}>
          {props.workspaces.map((workspace) => {
            const on = !all && isMcpWorkspaceOn(chosen, workspace.key)
            return (
              <ListRow
                key={workspace.key}
                title={workspace.name}
                wrapTitle
                leading={<Folder size={18} color={colors.textSecondary} />}
                selected={on}
                accessibilityRole="checkbox"
                disabled={!props.online}
                onPress={() => {
                  // ListRow ticks a pick; unticking a checkbox is a toggle too.
                  if (on) {
                    triggerSelection()
                  }
                  choose(
                    toggleMcpWorkspace(chosen, workspace.key, knownNames),
                    all ? undefined : chosen
                  )
                }}
              />
            )
          })}
        </SettingsSection>
      ) : null}
      <SettingsSection
        footer={
          props.showBotsHint ? (
            <>
              <SettingsNote>
                {t('mcpServers.appliesToNewNote', 'Changes apply to new sessions.')}
              </SettingsNote>
              {/* Why: a bot takes these servers only once its own switch is on, even when enabled here. */}
              <SettingsNote>
                {t(
                  'mcpServers.workspacesBotsHint',
                  'Bots also need “{{setting}}” on in each bot’s Tools settings.',
                  { setting: t('bots.tools.hostMcpServers', 'Your MCP servers') }
                )}
              </SettingsNote>
            </>
          ) : (
            t('mcpServers.appliesToNewNote', 'Changes apply to new sessions.')
          )
        }
      >
        <ListRow
          title={laterLabel}
          accessory={
            <MobileSwitch
              value={chosen.later}
              // Flipping it writes out every known workspace's state; disabled before workspaces list.
              disabled={!props.online || !props.workspacesLoaded}
              accessibilityLabel={laterLabel}
              onValueChange={(later) =>
                choose(setMcpWorkspacesLater(chosen, knownKeys, later), chosen)
              }
            />
          }
        />
      </SettingsSection>
    </McpPageFrame>
  )
}
