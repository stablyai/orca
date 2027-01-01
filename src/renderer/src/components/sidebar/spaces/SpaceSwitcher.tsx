import { useEffect, useRef } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { isScoped } from '@/lib/spaces/space-scope'
import { spaceName } from './space-name'
import { useSpaces, type Spaces } from '@/lib/spaces/space-storage'
import { showSpace } from './space-switching'
import { SpaceGlyph } from './SpaceGlyph'
import { useWaitingSpaces } from './use-waiting-spaces'

function SpaceBar({ layout, active }: Spaces): React.JSX.Element {
  const t = useTranslate()
  const waiting = useWaitingSpaces(layout)
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active.id, layout])
  return (
    <nav
      aria-label={t('sidebar.spaces.label', 'Spaces')}
      className="mx-2 flex items-center justify-center-safe gap-1 overflow-x-auto px-0.5 py-1 scrollbar-none"
    >
      {layout.spaces.map((space) => {
        const isActive = space.id === active.id
        const isWaiting = !isActive && waiting.has(space.id)
        const name = spaceName(space, t)
        const label = isWaiting
          ? t('sidebar.spaces.waiting', '{{name}}: an agent needs you', { name })
          : name
        return (
          <Tooltip key={space.id}>
            <TooltipTrigger asChild>
              <button
                ref={isActive ? current : undefined}
                type="button"
                aria-label={label}
                aria-current={isActive ? 'true' : undefined}
                className={cn(
                  'relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                  isActive
                    ? 'bg-worktree-sidebar-foreground/10'
                    : 'hover:bg-worktree-sidebar-foreground/6 hover:text-foreground'
                )}
                onClick={() => {
                  appStoreActions.setSidebarBody('workspaces')
                  showSpace(space.id)
                }}
              >
                <SpaceGlyph
                  emoji={space.emoji}
                  className={cn(
                    isActive
                      ? 'text-foreground'
                      : space.emoji &&
                          'opacity-70 brightness-60 grayscale dark:opacity-75 dark:brightness-150'
                  )}
                />
                {isWaiting ? (
                  <span
                    aria-hidden
                    className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-agent-question"
                  />
                ) : null}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </nav>
  )
}

export function SpaceSwitcher(): React.JSX.Element | null {
  const spaces = useSpaces()
  return isScoped(spaces) ? <SpaceBar {...spaces} /> : null
}

/** Names the Space on screen, since dots alone do not tell them apart. */
export function SpaceTitle(): React.JSX.Element | null {
  const t = useTranslate()
  const spaces = useSpaces()
  return isScoped(spaces) ? (
    <div className="mt-2 flex h-7 min-w-0 shrink-0 items-center px-4 text-xs font-semibold text-worktree-sidebar-foreground select-none">
      <span className="truncate">{spaceName(spaces.active, t)}</span>
    </div>
  ) : null
}
