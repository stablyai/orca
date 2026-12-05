import React, { useMemo } from 'react'
import { Bot, ChevronDown, Plus } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { formatShortTimeAgo } from '../../../../shared/time-format/short-time-ago'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { listOfficeSessions } from '../../../../shared/offices/office-edits'
import {
  isOfficeBotMode,
  type Office,
  type OfficeSession
} from '../../../../shared/offices/office-record'
import { describeOfficeRunsIn } from './office-runs-in'
import { useOfficeBotModeLabel } from './office-bot-mode'
import { useOfficeSessionView } from './office-session-view'
import { OfficeSessionStatusMark, openOfficeSessionOrSay } from './OfficeSessionCard'

const PANEL_SESSIONS = 30

function PanelGroup({
  title,
  count,
  children
}: {
  title: string
  count?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="flex flex-col">
      <div className="mt-2.5 flex h-7 items-center gap-1.5 rounded-md bg-accent/60 px-2 text-xs font-semibold text-foreground">
        {title}
        {count !== undefined ? <span className="ml-auto tabular-nums">{count}</span> : null}
      </div>
      {children}
    </section>
  )
}

/** The office's own right panel: who's in it, where it runs, and the sessions it started. */
export function OfficePanel({ office }: { office: Office }): React.JSX.Element {
  const t = useTranslate()
  const { setOfficeMemberEnabled, setOfficeBotMode, setOfficeDialog } = useAppStore(
    useShallow((s) => ({
      setOfficeMemberEnabled: s.setOfficeMemberEnabled,
      setOfficeBotMode: s.setOfficeBotMode,
      setOfficeDialog: s.setOfficeDialog
    }))
  )
  const runsIn = useAppStore(useShallow((s) => describeOfficeRunsIn(s, office.runsIn)))
  const modeLabel = useOfficeBotModeLabel()
  const sessions = useMemo(() => listOfficeSessions(office).slice(0, PANEL_SESSIONS), [office])
  const editRunsIn = (): void => setOfficeDialog({ officeId: office.id })
  const memberCount = office.members.filter((member) => member.enabled).length

  return (
    <aside className="flex min-h-0 w-[300px] shrink-0 flex-col overflow-y-auto border-l border-sidebar-border bg-sidebar px-2.5 pb-3 scrollbar-sleek">
      <div className="flex items-start gap-2 px-0.5 pt-2.5">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-foreground">
            {t('office.panel.title', 'Office')}
          </div>
          <div className="truncate text-2xs text-muted-foreground">{office.name}</div>
        </div>
      </div>

      <PanelGroup title={t('office.panel.members', 'Members')} count={memberCount}>
        {office.members.map((member) => {
          const label = formatAgentTypeLabel(member.agent)
          return (
            <div
              key={member.agent}
              className={cn(
                'flex h-8 items-center gap-2 px-1.5 text-[13px] transition-opacity',
                !member.enabled && 'opacity-45'
              )}
            >
              <AgentTypeIcon agentType={member.agent} size={14} />
              <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
              <Switch
                size="compact"
                checked={member.enabled}
                aria-label={t('office.panel.memberSwitch', '{{agent}} takes work in this office', {
                  agent: label
                })}
                onCheckedChange={(checked) =>
                  setOfficeMemberEnabled(office.id, member.agent, checked)
                }
              />
            </div>
          )
        })}
        <div className="flex h-8 items-center gap-2 px-1.5 text-[13px]">
          <Bot className="size-3.5 shrink-0 text-ai-action-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium">
            {t('office.panel.bot', 'Orca Bot')}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="xs">
                {modeLabel(office.bot.mode)}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={office.bot.mode}
                onValueChange={(mode) => isOfficeBotMode(mode) && setOfficeBotMode(office.id, mode)}
              >
                {(['off', 'discuss', 'delegate'] as const).map((mode) => (
                  <DropdownMenuRadioItem key={mode} value={mode}>
                    {modeLabel(mode)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <button
          type="button"
          className="flex h-7 items-center gap-2 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          onClick={editRunsIn}
        >
          <Plus className="size-3" aria-hidden />
          {t('office.panel.addAgent', 'Add agent')}
        </button>
      </PanelGroup>

      <PanelGroup title={t('office.panel.runsIn', 'Runs in')}>
        {[
          [t('office.runsIn.project', 'Project'), runsIn?.project],
          [t('office.runsIn.workspace', 'Workspace'), runsIn?.workspace],
          [
            t('office.runsIn.taskGroup', 'Task group'),
            runsIn
              ? (runsIn.taskGroup ?? t('office.runsIn.noTaskGroup', 'No task group'))
              : undefined
          ]
        ].map(([key, value]) => (
          <button
            key={key}
            type="button"
            className="flex h-8 items-center gap-2 rounded-md px-1.5 text-left text-[13px] hover:bg-accent/50"
            onClick={editRunsIn}
          >
            <span className="w-20 shrink-0 text-muted-foreground">{key}</span>
            <span className={cn('min-w-0 flex-1 truncate', !value && 'text-muted-foreground')}>
              {value ?? t('office.runsIn.choose', 'Choose…')}
            </span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        ))}
      </PanelGroup>

      <PanelGroup title={t('office.panel.sessions', 'Office sessions')} count={sessions.length}>
        {sessions.length === 0 ? (
          <p className="px-1.5 py-2 text-xs text-muted-foreground">
            {t('office.panel.noSessions', 'Sessions this office starts show up here.')}
          </p>
        ) : (
          sessions.map((session) => (
            <OfficePanelSession key={session.sessionId} session={session} />
          ))
        )}
      </PanelGroup>
    </aside>
  )
}

function OfficePanelSession({ session }: { session: OfficeSession }): React.JSX.Element {
  const t = useTranslate()
  const view = useOfficeSessionView(session)
  const now = useNow(30_000)
  const agentLabel = formatAgentTypeLabel(session.agent)
  return (
    <button
      type="button"
      className="flex flex-col gap-1 border-b border-border px-1.5 py-2 text-left hover:bg-accent/40"
      onClick={() =>
        openOfficeSessionOrSay(session, t('office.chat.openFailed', 'Could not open this session.'))
      }
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
          {view.title || t('office.chat.untitledSession', 'New session')}
        </span>
        <OfficeSessionStatusMark status={view.status} />
      </span>
      {view.reply ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">{view.reply}</span>
      ) : null}
      <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        {session.role === 'bot' ? (
          <Bot className="size-3 text-ai-action-accent" aria-hidden />
        ) : (
          <AgentTypeIcon agentType={session.agent} size={12} />
        )}
        {session.role === 'bot'
          ? t('office.chat.botSpeaker', 'Orca Bot · {{agent}}', { agent: agentLabel })
          : agentLabel}
        <span aria-hidden>·</span>
        {formatShortTimeAgo(session.startedAt, now)}
      </span>
    </button>
  )
}
