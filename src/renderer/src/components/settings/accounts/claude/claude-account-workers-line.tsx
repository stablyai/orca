import type { ClaudeAccountWorkers } from '@/lib/agent-session/accounts/claude/claude-account-workers'
import type { useTranslate } from '@/i18n/use-translate'

export function claudeAccountWorkersLine(
  workers: ClaudeAccountWorkers | undefined,
  t: ReturnType<typeof useTranslate>
): React.JSX.Element | null {
  if (!workers) {
    return null
  }
  return (
    <div>
      {t('accounts.claude.workersInUse', 'Claude sessions: {{value0}}', {
        value0: workers.sessions
      })}
      {workers.workspaces.length > 0 ? ` · ${workers.workspaces.join(', ')}` : null}
    </div>
  )
}
