import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Ellipsis,
  GripVertical,
  Pencil,
  Pin,
  Radio,
  Trash2,
  Wifi
} from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  directRouteCopy,
  directRouteStatus
} from '../../../../../../shared/remote-runtime/routes/direct-route-copy'
import type {
  RouteRow,
  RouteSnapshot
} from '../../../../../../shared/remote-runtime/routes/route-preferences'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'

type Props = {
  row: RouteRow
  snapshot: RouteSnapshot
  disabled: boolean
  index: number
  move: (to: number) => void
  test: () => void
  connect: () => void
  pin: () => void
  edit: () => void
  remove: () => void
}

export function ServerRouteRow({
  row,
  snapshot,
  disabled,
  index,
  move,
  test,
  connect,
  pin,
  edit,
  remove
}: Props): React.JSX.Element {
  const copy = directRouteCopy(useTranslate())
  const single = snapshot.routes.length === 1
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id: row.id, disabled: disabled || single })
  const active = snapshot.activeId === row.id
  const pinned = snapshot.pinnedId === row.id
  const status = directRouteStatus(copy, row, snapshot)
  const detail = [copy[row.network], copy[row.source], row.stale ? copy.stale : null, status]
    .filter(Boolean)
    .join(' · ')
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'relative flex min-w-0 items-center gap-1.5 rounded-md py-1.5',
        isDragging && 'z-10 bg-popover shadow-floating'
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        variant="ghost-muted"
        size="icon-xs"
        disabled={disabled || single}
        aria-label={`${copy.move} ${row.address}`}
        className="touch-none cursor-grab active:cursor-grabbing"
      >
        <GripVertical className="size-4" />
      </Button>
      <span className="w-4 text-center text-muted-foreground tabular-nums">{index + 1}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="min-w-0 truncate font-mono text-foreground" title={row.address}>
            {row.address}
          </span>
          {active && (
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <Check className="size-3" />
              {copy.active}
            </span>
          )}
          {pinned ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Pin className="size-3" />
              {copy.pinned}
            </span>
          ) : (
            index === 0 &&
            !snapshot.pinnedId && <span className="text-muted-foreground">{copy.first}</span>
          )}
        </div>
        <div className="mt-0.5 truncate text-2xs text-muted-foreground" title={detail}>
          {detail}
        </div>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            disabled={disabled}
            variant="ghost"
            size="icon-xs"
            aria-label={`${copy.actions} ${row.address}`}
          >
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={active || (!!snapshot.pinnedId && !pinned)}
            onSelect={connect}
          >
            <Wifi />
            {copy.connect}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={pin}>
            <Pin />
            {pinned ? copy.auto : copy.pin}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={test}>
            <Radio />
            {copy.test}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!index} onSelect={() => move(index - 1)}>
            <ArrowUp />
            {copy.moveUp}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={index === snapshot.routes.length - 1}
            onSelect={() => move(index + 1)}
          >
            <ArrowDown />
            {copy.moveDown}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={edit}>
            <Pencil />
            {copy.edit}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={single} onSelect={remove} variant="destructive">
            <Trash2 />
            {copy.remove}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
