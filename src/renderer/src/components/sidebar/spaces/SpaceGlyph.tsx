import { cn } from '@/lib/class-names'

export function SpaceGlyph({
  emoji,
  className
}: {
  emoji?: string
  className?: string
}): React.JSX.Element {
  return (
    <span aria-hidden className={cn('flex size-4 items-center justify-center', className)}>
      {emoji ? (
        <span className="text-[13px] leading-none">{emoji}</span>
      ) : (
        <span className="size-1.5 rounded-full bg-current forced-colors:bg-[CanvasText]" />
      )}
    </span>
  )
}
