// What a proposed bot may do and its project: always on the open card, never in Details.
import { Folder } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotProposal } from '#shared/bots/create/bot-proposal'
import { StateIndicatorTooltip } from '../agent/status/StateIndicatorTooltip'
import { nativeChatPermissionModeDescription } from '@/lib/agent-session/options/native-chat-permission-mode-labels'
import { NativeChatPermissionModeName } from './session/options/controls/NativeChatPermissionModePicker'

export function NativeChatBotOfferAccess({
  proposal: { agent, permissionMode, project }
}: {
  proposal: Pick<BotProposal, 'agent' | 'permissionMode' | 'project'>
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!permissionMode && !project) {
    return null
  }
  return (
    <div className="mb-1 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3">
        {permissionMode ? <NativeChatPermissionModeName mode={permissionMode} /> : null}
        {project ? (
          <StateIndicatorTooltip label={project.name}>
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <Folder className="size-3 shrink-0" aria-hidden />
              <span className="sr-only">{t('bots.settingsView.project', 'Project')}</span>
              <span className="truncate">{project.name}</span>
            </span>
          </StateIndicatorTooltip>
        ) : null}
      </div>
      {permissionMode === 'full-access' ? (
        <p className="text-status-warning-text">
          {nativeChatPermissionModeDescription(permissionMode, agent, t)}
        </p>
      ) : null}
    </div>
  )
}
