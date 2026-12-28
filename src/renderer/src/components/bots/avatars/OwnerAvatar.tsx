import { UserRound } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { BotAvatarTile } from './BotAvatar'

/** The owner's mark, on the tile the bots' pictures use. */
export function OwnerAvatar({ className }: { className: string }): React.JSX.Element {
  return (
    <BotAvatarTile
      src={null}
      fallback={<UserRound className="size-3" />}
      className={cn('text-muted-foreground', className)}
    />
  )
}
