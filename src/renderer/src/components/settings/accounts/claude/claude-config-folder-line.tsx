import { FolderOpen } from 'lucide-react'
import type { ClaudeConfigFolderProblem } from '../../../../../../shared/agent-accounts/claude/claude-config-dirs'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'

function problemText(problem: ClaudeConfigFolderProblem, t: Translate): string {
  switch (problem) {
    case 'missing':
      return t('accounts.claude.configFolderMissing', 'Folder not found')
    case 'not-folder':
      return t('accounts.claude.configFolderNotFolder', 'Not a folder')
    case 'unreadable':
      return t('accounts.claude.configFolderUnreadable', "Can't read folder")
  }
}

/** The folder a Claude account reads skills, agents, hooks, plugins, CLAUDE.md and settings from. */
export function ClaudeConfigFolderLine({
  dir,
  chosen,
  problem,
  systemDefault,
  identity,
  disabled,
  t,
  onChange,
  onReset
}: {
  dir: string
  chosen: boolean
  problem?: ClaudeConfigFolderProblem
  /** System default also takes its login from this folder. */
  systemDefault: boolean
  identity: string
  disabled: boolean
  t: Translate
  onChange: () => void
  onReset: () => void
}): React.JSX.Element {
  const label = systemDefault
    ? t('accounts.claude.configAndLoginFolder', 'Config and login folder')
    : t('accounts.claude.configFolder', 'Config folder')
  const changeLabel = t('accounts.claude.changeConfigFolder', 'Change')
  const resetLabel = t('accounts.claude.useDefaultConfigFolder', 'Use default')
  return (
    <div
      data-claude-config-folder=""
      className="min-w-0 text-settings-detail text-muted-foreground"
    >
      {/* The buttons wrap together, after the path, only when the row is too narrow. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <span className="flex min-w-0 items-center gap-x-1.5">
          <FolderOpen aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="shrink-0">{label}:</span>
          <span className="min-w-0 truncate font-mono text-foreground" title={dir}>
            {dir}
          </span>
        </span>
        <span className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={`${changeLabel} · ${label} · ${identity}`}
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation()
              onChange()
            }}
          >
            {changeLabel}
          </Button>
          {chosen ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={`${resetLabel} · ${label} · ${identity}`}
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation()
                onReset()
              }}
            >
              {resetLabel}
            </Button>
          ) : null}
        </span>
      </div>
      {problem ? (
        <div className="text-destructive">
          {problemText(problem, t)}.{' '}
          {t(
            'accounts.claude.configFolderBlocksChats',
            "Chats on this account won't start until you change it."
          )}
        </div>
      ) : null}
    </div>
  )
}
