import { AgentProgressRing } from '@/components/agent/status/AgentProgressRing'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalProgress } from '../../../../../shared/terminal/output/terminal-progress'

/** What a terminal program reports about its own work: a filling ring, or a spinner without a percentage. */
export function TerminalProgressMark({
  progress
}: {
  progress: TerminalProgress
}): React.JSX.Element {
  const t = useTranslate()
  const { state, percent } = progress
  const stateLabel =
    state === 'error'
      ? t('components.tab.bar.TerminalProgressMark.error', 'Progress stopped with an error')
      : state === 'paused'
        ? t('components.tab.bar.TerminalProgressMark.paused', 'Progress paused')
        : t('components.tab.bar.TerminalProgressMark.running', 'In progress')
  if (state === 'indeterminate') {
    return (
      <span role="img" aria-label={stateLabel} className="inline-flex size-3 shrink-0">
        <AgentWorkingSpinner size={12} />
      </span>
    )
  }
  return (
    <AgentProgressRing
      // An error or pause without a percentage colors the whole ring.
      percent={percent ?? 100}
      tone={state === 'normal' ? 'working' : state === 'error' ? 'failed' : 'paused'}
      label={percent === null ? stateLabel : `${stateLabel} · ${percent}%`}
      className="size-3"
    />
  )
}
