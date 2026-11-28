import { useMemo, useState } from 'react'
import { ChevronDown, Monitor, Server } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatSessionContextSection } from './NativeChatSessionContextSection'
import { NativeChatSessionConnectorsSection } from './NativeChatSessionConnectorsSection'
import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import type { NativeChatSessionMenuSource } from './use-native-chat-session-menu-source'
import { sessionMenuHostRows } from './native-chat-session-menu-hosts'
import {
  NativeChatSessionEnvironmentSection,
  sessionMenuHostLabel
} from './NativeChatSessionEnvironmentSection'
import { useNativeChatSessionWorkspace } from './use-native-chat-session-workspace'

/** The composer's per-session menu: where the chat runs, a new session elsewhere, its context and its connectors. */
export function NativeChatSessionMenu({
  source,
  contextUsage,
  focusComposer
}: {
  source: NativeChatSessionMenuSource
  contextUsage?: NativeChatContextUsageSummary | null
  focusComposer?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const workspace = useNativeChatSessionWorkspace(source.worktreeId)
  const { hostOptions } = useSidebarHostScopeOptions()
  const current = useMemo(
    () => sessionMenuHostRows(hostOptions, workspace.hostId).find((row) => row.current),
    [hostOptions, workspace.hostId]
  )
  const hostLabel = current
    ? sessionMenuHostLabel(current.option)
    : translateLocalExecutionHostLabel()
  const HostIcon = current && current.option.kind !== 'local' ? Server : Monitor
  const close = (): void => setOpen(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-native-chat-session-menu=""
          aria-label={t('components.native-chat.sessionMenu.label', 'Session: {{host}}', {
            host: hostLabel
          })}
          className="flex h-7 max-w-40 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
          onMouseDown={(event) => event.preventDefault()}
        >
          <HostIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{hostLabel}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-80 p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusComposer?.()
        }}
      >
        <NativeChatSessionEnvironmentSection workspace={workspace} onDone={close} />
        <Separator />
        <NativeChatSessionContextSection usage={contextUsage} />
        <Separator />
        <NativeChatSessionConnectorsSection source={source} onDone={close} />
      </PopoverContent>
    </Popover>
  )
}
