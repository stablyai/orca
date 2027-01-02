import { Check, Copy, Pencil, Pin, PinOff, TerminalSquare, Trash2 } from 'lucide-react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  TerminalQuickCommand,
  TerminalQuickCommandScope
} from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import {
  getTerminalQuickCommandBody,
  getTerminalQuickCommandScope,
  isTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { RepoBadgeMark } from '../../repo/RepoBadgeLabel'
import { RepoMark, type RepoMarkRepo } from '../../repo/RepoMark'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../section-layout/SettingsGroup'
import { getQuickCommandRepoLabel } from './QuickCommandsScopeFilter'

type QuickCommandRepo = RepoMarkRepo & Pick<Repo, 'path'>

function getScopeLabel(
  scope: TerminalQuickCommandScope,
  repoById: Map<string, QuickCommandRepo>,
  t: Translate = translate
): string {
  if (scope.type === 'global') {
    return t('settings.shortcuts.groups.global', 'Global')
  }
  const repo = repoById.get(scope.repoId)
  return repo
    ? getQuickCommandRepoLabel(repo)
    : t('auto.components.settings.QuickCommandsPane.missingProject', 'Missing project')
}

function getRunModeLabel(command: TerminalQuickCommand, t: Translate = translate): string {
  if (isTerminalAgentQuickCommand(command)) {
    return t('auto.components.settings.QuickCommandsPane.4ccc63da87', 'Agent')
  }
  return command.appendEnter
    ? t('auto.components.settings.QuickCommandsPane.9b3e338d62', 'Enter')
    : t('auto.components.settings.QuickCommandsPane.9fcfc29519', 'Insert')
}

function QuickCommandRow({
  command,
  repoById,
  pinned,
  onPinnedChange,
  onEdit,
  onRemove
}: {
  command: TerminalQuickCommand
  repoById: Map<string, QuickCommandRepo>
  pinned: boolean
  onPinnedChange: (command: TerminalQuickCommand, pinned: boolean) => void
  onEdit: (command: TerminalQuickCommand) => void
  onRemove: (command: TerminalQuickCommand) => void
}): React.JSX.Element {
  const t = useTranslate()
  const scope = getTerminalQuickCommandScope(command)
  const body = getTerminalQuickCommandBody(command)
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(body)
  const commandName = command.label || 'quick command'

  const copyLabel =
    status === 'copied'
      ? t('auto.components.settings.QuickCommandsPane.8d525e5f15', 'Copied')
      : status === 'failed'
        ? t('auto.components.settings.QuickCommandsPane.53b17a4b1b', "Couldn't copy")
        : canCopy
          ? t('auto.components.settings.QuickCommandsPane.a9a564b7e7', 'Copy {{value0}}', {
              value0: commandName
            })
          : t('auto.components.settings.QuickCommandsPane.69a1441a21', 'Nothing to copy')
  const editLabel = t('auto.components.settings.QuickCommandsPane.7d90fd5299', 'Edit {{value0}}', {
    value0: commandName
  })
  const pinLabel = pinned
    ? t('settings.quickCommands.unpinFromChat', 'Unpin {{value0}} from chats', {
        value0: commandName
      })
    : t('settings.quickCommands.pinToChat', 'Pin {{value0}} above the message box in chats', {
        value0: commandName
      })

  return (
    <div className="group/qc flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-accent/60 focus-within:bg-accent/60">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <div className="truncate text-sm font-medium">
            {command.label ||
              t('auto.components.settings.QuickCommandsPane.2bb9e38e93', 'Untitled')}
          </div>
          {pinned ? <Pin aria-hidden className="size-3 shrink-0 text-muted-foreground" /> : null}
          <Badge variant="outline" className="max-w-44 gap-1.5 text-[11px] font-normal">
            {scope.type === 'repo' ? (
              <>
                {repoById.get(scope.repoId) ? (
                  <RepoMark repo={repoById.get(scope.repoId)!} />
                ) : (
                  <RepoBadgeMark color={undefined} />
                )}
                <span className="truncate">{getScopeLabel(scope, repoById, t)}</span>
              </>
            ) : (
              <span className="truncate">{getScopeLabel(scope, repoById, t)}</span>
            )}
          </Badge>
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {isTerminalAgentQuickCommand(command) ? (
            <span className="shrink-0">
              <AgentIcon agent={command.agent} size={12} />
            </span>
          ) : null}
          <span className={cn('truncate', isTerminalAgentQuickCommand(command) ? '' : 'font-mono')}>
            {isTerminalAgentQuickCommand(command)
              ? `${getAgentLabel(command.agent)}: ${body}`
              : body ||
                t('auto.components.settings.QuickCommandsPane.0252ddd578', 'No command text')}
          </span>
        </div>
      </div>
      <div className="w-12 shrink-0 text-right text-[11px] text-muted-foreground">
        {getRunModeLabel(command, t)}
      </div>
      {/* Touch devices cannot hover, so keep actions visible there. */}
      <div className="flex shrink-0 items-center gap-0.5 transition-opacity can-hover:opacity-0 group-hover/qc:opacity-100 group-focus-within/qc:opacity-100">
        {isTerminalAgentQuickCommand(command) ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={pinLabel}
            title={pinLabel}
            onClick={() => onPinnedChange(command, !pinned)}
          >
            {pinned ? <PinOff /> : <Pin />}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={editLabel}
          title={editLabel}
          onClick={() => onEdit(command)}
        >
          <Pencil />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={!canCopy}
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void copyText()}
          className={cn(
            status === 'copied' && 'text-status-success',
            status === 'failed' && 'text-destructive'
          )}
        >
          {status === 'copied' ? <Check /> : <Copy />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t(
            'auto.components.settings.QuickCommandsPane.8764c6e9e4',
            'Remove {{value0}}',
            { value0: commandName }
          )}
          onClick={() => onRemove(command)}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  )
}

function QuickCommandsEmptyState({
  hasCommands,
  hasQuery
}: {
  hasCommands: boolean
  hasQuery: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (hasCommands) {
    return (
      <div className="px-2 py-10 text-center text-sm text-muted-foreground">
        {hasQuery
          ? t(
              'auto.components.settings.QuickCommandsList.noSearchMatches',
              'No commands match this search.'
            )
          : t(
              'auto.components.settings.QuickCommandsPane.3eb9897ab0',
              'No commands in the selected scopes.'
            )}
      </div>
    )
  }
  // The toolbar already provides Add Command.
  return (
    <div className="flex flex-col items-center gap-3 px-2 py-10 text-center">
      <TerminalSquare className="size-7 text-muted-foreground/50" />
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {t('auto.components.settings.QuickCommandsPane.38d61927e6', 'No quick commands saved.')}
        </p>
        <p className="text-xs text-muted-foreground/80">
          {t(
            'auto.components.settings.QuickCommandsPane.c36912efd5',
            'Run them from the Quick Commands button in the tab bar, or right-click inside any terminal.'
          )}
        </p>
      </div>
    </div>
  )
}

export function QuickCommandsList({
  commands,
  visibleCommands,
  hasQuery,
  repoById,
  isPinned,
  onPinnedChange,
  onEdit,
  onRemove
}: {
  commands: TerminalQuickCommand[]
  visibleCommands: TerminalQuickCommand[]
  hasQuery: boolean
  repoById: Map<string, QuickCommandRepo>
  isPinned: (command: TerminalQuickCommand) => boolean
  onPinnedChange: (command: TerminalQuickCommand, pinned: boolean) => void
  onEdit: (command: TerminalQuickCommand) => void
  onRemove: (command: TerminalQuickCommand) => void
}): React.JSX.Element {
  if (visibleCommands.length === 0) {
    return <QuickCommandsEmptyState hasCommands={commands.length > 0} hasQuery={hasQuery} />
  }
  return (
    <div
      className={cn(
        '-mx-2 divide-y divide-border/50',
        // Past five commands the list scrolls under the toolbar, at about five and a half rows.
        visibleCommands.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
          'max-h-[21.25rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
      )}
    >
      {visibleCommands.map((command) => (
        <QuickCommandRow
          key={command.id}
          command={command}
          repoById={repoById}
          pinned={isPinned(command)}
          onPinnedChange={onPinnedChange}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      ))}
    </div>
  )
}
