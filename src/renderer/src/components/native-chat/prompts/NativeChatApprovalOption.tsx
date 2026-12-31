import { CornerDownLeft, Loader2 } from 'lucide-react'
import { cn } from '@/lib/class-names'

type NativeChatApprovalOptionProps = {
  label: string
  /** What choosing it does beyond its label, shown on hover: what "Always allow" saves, and where. */
  hint?: string
  /** The card's default answer: filled, and focused as the card opens. */
  primary: boolean
  /** The request's text: focus starts on the default answer, past it. */
  describedBy?: string
  /** Reads as a quiet link: a sign-in request's back-out. */
  ghost: boolean
  /** Shows that Enter answers with it. */
  enterHint?: boolean
  /** The modifier Enter needs to answer with it, when it needs one. */
  enterModifier?: string
  quiet: boolean
  disabled: boolean
  sending: boolean
  onClick: () => void
}

export function NativeChatApprovalOption({
  label,
  hint,
  primary,
  describedBy,
  ghost,
  enterHint = false,
  enterModifier,
  quiet,
  disabled,
  sending,
  onClick
}: NativeChatApprovalOptionProps): React.JSX.Element {
  return (
    <button
      type="button"
      title={hint}
      data-native-chat-prompt-card-focus-target={primary || undefined}
      aria-describedby={primary ? describedBy : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'min-w-0 max-w-full text-balance wrap-anywhere rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
        quiet ? 'min-h-8 px-3 py-1 text-xs font-medium' : 'px-4 py-1.5 text-sm font-semibold',
        primary
          ? 'bg-primary text-primary-foreground hover:bg-primary/90'
          : ghost
            ? 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
            : quiet
              ? 'bg-chat-foreground/8 text-chat-foreground hover:bg-chat-foreground/14'
              : 'border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground'
      )}
    >
      {sending || enterHint ? (
        <span className="inline-flex max-w-full items-center gap-1.5">
          {sending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          {label}
          {enterHint ? (
            <span aria-hidden className="inline-flex items-center gap-0.5 text-2xs opacity-60">
              {enterModifier}
              <CornerDownLeft className="size-3" />
            </span>
          ) : null}
        </span>
      ) : (
        label
      )}
    </button>
  )
}
