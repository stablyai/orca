import { CornerDownRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalParentSessionLink } from './terminal-parent-session-link'

export function sortableTabHoverDescription(
  t: ReturnType<typeof useTranslate>,
  fork: { describeSource: () => string } | undefined,
  parentSession: TerminalParentSessionLink | undefined
): { description?: string | (() => string); showWhenUnclipped?: true } {
  if (fork) {
    return { description: fork.describeSource, showWhenUnclipped: true }
  }
  if (parentSession) {
    return {
      description: t('components.tab.bar.SortableTab.parentSession', 'From {{session}}', {
        session: parentSession.title
      }),
      showWhenUnclipped: true
    }
  }
  return {}
}

export function TerminalParentSessionIndicator({
  parentSession
}: {
  parentSession: TerminalParentSessionLink | undefined
}): React.JSX.Element | null {
  return parentSession ? (
    <CornerDownRight
      aria-hidden="true"
      data-tab-parent-session-indicator=""
      className="mr-1 size-3 shrink-0 text-muted-foreground/75"
    />
  ) : null
}

export function terminalParentSessionHoverAlert(
  parentSession: TerminalParentSessionLink | undefined
): ((dismiss: () => void) => React.JSX.Element) | undefined {
  return parentSession?.canJump
    ? (dismiss) => (
        <TerminalParentSessionHoverLink parentSession={parentSession} dismiss={dismiss} />
      )
    : undefined
}

export function TerminalParentSessionHoverLink({
  parentSession,
  dismiss
}: {
  parentSession: TerminalParentSessionLink
  dismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="link-muted"
      size="inlineInherit"
      data-tab-hover-jump-parent-session=""
      className="max-w-full"
      onClick={() => {
        dismiss()
        parentSession.onJump()
      }}
    >
      <CornerDownRight className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">
        {t('components.tab.bar.SortableTab.goToParentSession', 'Go to {{session}}', {
          session: parentSession.title
        })}
      </span>
    </Button>
  )
}
