import { User } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { ConnectorAvatar } from './ConnectorAvatar'

/** A teammate's circle: the first letters of their name, or a small person when they have none. */
export function PersonAvatar({
  name,
  className
}: {
  name: string | null
  className?: string
}): React.JSX.Element {
  return name ? (
    <ConnectorAvatar avatarUrl={null} name={name} className={className} />
  ) : (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground',
        className
      )}
    >
      <User className="size-2/3" />
    </span>
  )
}
