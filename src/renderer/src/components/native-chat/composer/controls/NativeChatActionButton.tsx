import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'

export function NativeChatActionButton({
  primary = false,
  wraps = false,
  label,
  icon,
  title,
  children,
  href,
  disabled,
  onClick
}: {
  primary?: boolean
  /** Takes a second line where the row is too narrow for its label. */
  wraps?: boolean
  label?: string
  icon?: React.ReactNode
  title?: string
  children?: React.ReactNode
  href?: string
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  const content =
    children ??
    (icon ? (
      <>
        {icon}
        {label}
      </>
    ) : (
      label
    ))
  return (
    <Button
      type={href ? undefined : 'button'}
      variant={primary ? 'default' : 'outline'}
      size={primary ? 'lg' : 'xs'}
      className={cn(
        (primary || wraps) && 'h-auto max-w-full whitespace-normal',
        primary && 'min-h-10',
        wraps && 'min-h-6 text-start [overflow-wrap:anywhere]'
      )}
      asChild={Boolean(href)}
      disabled={disabled}
      title={title}
      onClick={(event) => {
        if (href) {
          event.preventDefault()
        }
        onClick()
      }}
    >
      {href ? <a href={href}>{content}</a> : content}
    </Button>
  )
}
