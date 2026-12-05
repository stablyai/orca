import { useState } from 'react'
import { RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { isResumableTuiAgent } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartRefusal,
  PaneAgentRestartResult
} from '../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import { nativeChatAgentRestartFailureText } from '../../native-chat/session/status/native-chat-agent-restart-copy'
import type { TerminalEndedAgent } from './terminal-ended-agent'

/** A terminal that ended under its agent keeps its pane and output, and offers that conversation back. */
export function TerminalAgentEndedOverlay({
  endedAgent,
  exitCode,
  onRestartAgent,
  onClose
}: {
  endedAgent: TerminalEndedAgent
  exitCode: number
  onRestartAgent: (mode: PaneAgentRestartMode) => Promise<PaneAgentRestartResult>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [refusal, setRefusal] = useState<PaneAgentRestartRefusal | null>(null)
  const agent = formatAgentTypeLabel(endedAgent.agent)
  const canResume = endedAgent.sessionId !== null && isResumableTuiAgent(endedAgent.agent)
  const restart = (mode: PaneAgentRestartMode): void => {
    void onRestartAgent(mode).then(
      (result) => setRefusal(result.ok ? null : result.reason),
      () => setRefusal('failed')
    )
  }
  const resumeLabel = t('terminal.agentExit.resumePreviousChat', 'Resume previous chat')
  const freshLabel = t('terminal.agentExit.startNewSession', 'Start new session')
  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex items-end justify-center p-4">
      <div
        role="alert"
        className="pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-xs"
      >
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">
            {t(
              'terminal.agentExit.terminalEndedTitle',
              'Terminal ended while {{agent}} was running',
              {
                agent
              }
            )}
          </div>
          <div className="text-xs text-muted-foreground">
            {refusal
              ? nativeChatAgentRestartFailureText(refusal, agent, t)
              : t(
                  'terminal.agentExit.terminalEndedDetail',
                  'The terminal process ended with exit code {{code}}. Its output is preserved.',
                  { code: exitCode }
                )}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <X />
            {t('auto.components.terminal.pane.TerminalProcessExitOverlay.close', 'Close')}
          </Button>
          {canResume ? (
            <Button type="button" variant="outline" size="sm" onClick={() => restart('fresh')}>
              {freshLabel}
            </Button>
          ) : null}
          <Button type="button" size="sm" onClick={() => restart(canResume ? 'resume' : 'fresh')}>
            <RotateCw />
            {canResume ? resumeLabel : freshLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
