import type React from 'react'
import { Eye, ShieldAlert } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { AgentCursorGlyph } from '../../browser-pane/agent-cursor/agent-cursor-glyph'
import { PluginContributionIcon } from '../../plugins/PluginContributionIcon'
import { getEditorFileTabModeIcon } from '../editor-tabs/editor-file-tab-mode-icon'
import { TerminalTabLeadingIcon } from '../terminal-tabs/TerminalTabLeadingIcon'
import type { TerminalTabActivityStatus } from '../terminal-tabs/terminal-tab-activity-status'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalProgress } from '../../../../../shared/terminal/output/terminal-progress'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'

export type TabLeadingIconSpec =
  | {
      kind: 'terminal'
      agent: TerminalAgent | null
      activityStatus: TerminalTabActivityStatus
      shell?: TerminalTab['shellOverride']
      showUnreadActivity: boolean
      progress?: number
      terminalProgress?: TerminalProgress | null
      identity?: React.ReactNode
    }
  | {
      kind: 'browser'
      faviconUrl?: string | null
      loading: boolean
      agentDriving: boolean
      agentDrivingLabel: string
    }
  | {
      kind: 'editor'
      file: Pick<OpenFile, 'filePath' | 'mode' | 'language'>
      customEditorIconUrl?: string
    }

/** Shared editor/simulator/mode icon chain for tabs, drag previews, and hover cards. */
export function EditorFileTabIcon({
  file,
  customEditorIconUrl,
  className
}: {
  file: Pick<OpenFile, 'filePath' | 'mode' | 'language'>
  customEditorIconUrl?: string
  className: string
}): React.JSX.Element {
  // Why: simulator tabs reuse this chrome with a synthetic path an icon theme would map to its file icon.
  const ModeIcon = getEditorFileTabModeIcon(file)
  return (
    <PluginContributionIcon
      url={customEditorIconUrl}
      fallback={ModeIcon ?? <FileTypeIcon filePath={file.filePath} className={className} />}
      className={className}
    />
  )
}

/** Shared leading icon renderer for resting tabs and their drag preview so both never diverge. */
export function TabLeadingIcon({
  spec,
  isActive
}: {
  spec: TabLeadingIconSpec
  isActive: boolean
}): React.JSX.Element {
  if (spec.kind === 'terminal') {
    return (
      <TerminalTabLeadingIcon
        agent={spec.agent}
        activityStatus={spec.activityStatus}
        shell={spec.shell}
        showUnreadActivity={spec.showUnreadActivity}
        isActive={isActive}
        progress={spec.progress}
        terminalProgress={spec.terminalProgress}
        identity={spec.identity}
      />
    )
  }

  if (spec.kind === 'browser') {
    if (spec.agentDriving) {
      // Why: the dimmed favicon keeps the site recognizable under the agent's arrow.
      return (
        <span
          role="img"
          aria-label={spec.agentDrivingLabel}
          className="relative mr-1 size-3 shrink-0"
        >
          <BrowserFavicon
            faviconUrl={spec.faviconUrl}
            className="size-3 opacity-30"
            fallbackClassName="text-blue-500"
          />
          <AgentCursorGlyph className="pointer-events-none absolute inset-0 size-3" />
        </span>
      )
    }
    return (
      <BrowserFavicon
        faviconUrl={spec.faviconUrl}
        loading={spec.loading}
        className="mr-1 size-3"
        fallbackClassName="text-blue-500"
      />
    )
  }

  if (spec.file.mode === 'conflict-review') {
    return (
      <ShieldAlert
        className={`mr-1 h-3 w-3 shrink-0 ${isActive ? 'text-status-warning' : 'text-status-warning/70'}`}
      />
    )
  }

  if (spec.file.mode === 'markdown-preview') {
    return (
      <Eye
        className={`mr-1.5 h-3.5 w-3.5 shrink-0 ${isActive ? 'text-foreground' : 'text-muted-foreground'}`}
      />
    )
  }

  const iconClass = `mr-1 h-3 w-3 shrink-0 ${isActive ? 'text-foreground' : 'text-muted-foreground'}`
  return (
    <EditorFileTabIcon
      file={spec.file}
      customEditorIconUrl={spec.customEditorIconUrl}
      className={iconClass}
    />
  )
}

/** Resolve the leading icon spec for a drag preview, falling back cleanly for minimal drag payloads. */
export function resolveTabDragLeadingIconSpec(drag: TabDragItemData): TabLeadingIconSpec {
  if (drag.leadingIcon) {
    return drag.leadingIcon
  }
  if (drag.tabType === 'browser') {
    return {
      kind: 'browser',
      faviconUrl: null,
      loading: false,
      agentDriving: false,
      agentDrivingLabel: ''
    }
  }
  if (drag.tabType === 'editor' || drag.tabType === 'simulator') {
    return {
      kind: 'editor',
      file: {
        filePath: drag.iconPath ?? drag.label,
        mode: 'edit',
        language: drag.tabType === 'simulator' ? 'simulator' : 'plaintext'
      }
    }
  }
  return {
    kind: 'terminal',
    agent: drag.agent ?? null,
    activityStatus: 'inactive',
    showUnreadActivity: false
  }
}
