import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import { NativeChatEffortLabel, useEffortLabel } from './NativeChatEffortLabel'
import { sayStartPageSessionOption } from './native-chat-session-option-labels-text'

/** The chat toolbar's model pill: agent, model and options, or only the logo in a compact toolbar. */
export function NativeChatModelPillLabel({
  icon,
  modelLabel,
  optionsLabel = '',
  effortOf,
  badge,
  compactIcon
}: {
  icon: ReactNode
  modelLabel: string
  /** The options' values, shown after the model. */
  optionsLabel?: string
  /** The new chat's choices, whose effort rolls to its next level as an open chat's does. */
  effortOf?: {
    agent: string | null
    model: SessionOptionDescriptor | undefined
    effort: SessionOptionDescriptor | undefined
  }
  badge?: ReactNode
  compactIcon: ReactNode
}): React.JSX.Element {
  const effortLabel = useEffortLabel({
    agent: effortOf?.agent ?? undefined,
    model: effortOf?.model,
    modelPending: false,
    effort: effortOf?.effort,
    pendingSwitch: null,
    optionsLabel,
    say: sayStartPageSessionOption
  })
  return (
    <>
      {/* Why: -mx-0.5 keeps the px-1.5 inset a direct svg child used to give xs buttons. */}
      <span data-composer-label className="-mx-0.5 flex min-w-0 items-center gap-1">
        {icon ? (
          <span aria-hidden className="inline-flex shrink-0">
            {icon}
          </span>
        ) : null}
        <span className="truncate text-chat-foreground">{modelLabel}</span>
        {optionsLabel ? (
          <span className="shrink-0">
            {effortLabel ? <NativeChatEffortLabel {...effortLabel} /> : null}
            {optionsLabel.slice(effortLabel?.label.length ?? 0)}
          </span>
        ) : null}
        {badge}
        <ChevronDown className="size-3 shrink-0" />
      </span>
      <span
        data-composer-compact-icon
        aria-hidden
        className="-mx-0.5 hidden h-3.5 min-w-3.5 shrink-0"
      >
        <span
          key={effortLabel?.step?.value}
          data-effort-nudge={effortLabel?.step?.direction}
          className="flex size-full items-center justify-center gap-1"
        >
          {compactIcon}
        </span>
      </span>
    </>
  )
}
