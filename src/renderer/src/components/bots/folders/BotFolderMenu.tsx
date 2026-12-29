import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRepoLucideIconOptions, RepoIconGlyph } from '../../repo/repo-icon'
import { createContext, createElement, useContext, type CSSProperties } from 'react'
import {
  House,
  Puzzle,
  CalendarDays,
  Clock,
  Mail,
  MessagesSquare,
  Users,
  Contact,
  ClipboardList,
  Target,
  Flag,
  Bookmark,
  GraduationCap,
  Newspaper,
  NotebookPen,
  ShoppingCart,
  Wallet,
  Landmark,
  TrendingUp,
  Plane,
  MapPin,
  Sun,
  Moon,
  Headphones,
  Film,
  Gamepad2,
  Gift,
  Leaf,
  Mountain,
  Flame,
  Zap,
  KeyRound,
  Lock,
  HeartPulse,
  Dumbbell,
  Languages,
  Search,
  Network,
  Workflow,
  MapPinned,
  PenTool,
  Mic,
  Radio,
  Bell,
  Truck,
  ShoppingBag,
  Trophy,
  Megaphone,
  Telescope,
  Settings2,
  FlaskConical,
  Layers,
  CodeXml,
  Heart,
  Star,
  BookOpen,
  ChartColumn,
  Lightbulb,
  Music,
  Camera,
  Coffee,
  Shield,
  Compass,
  Brain,
  Terminal,
  Cloud,
  FolderInput,
  FolderPlus,
  FolderMinus,
  Check,
  ArrowDown,
  ArrowUp,
  Pin,
  PinOff,
  type LucideIcon
} from 'lucide-react'
import type React from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isBotPin } from '../sidebar/ordering/bot-pins'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { BotFolder, FolderLayout } from './bot-sidebar-folders'

const folderIcons = {
  Layers,
  Megaphone,
  Telescope,
  Settings: Settings2,
  Flask: FlaskConical,
  Code: CodeXml,
  Heart,
  Star,
  Book: BookOpen,
  Chart: ChartColumn,
  Lightbulb,
  Music,
  Camera,
  Coffee,
  Shield,
  Compass,
  Brain,
  Terminal,
  Cloud,
  House,
  Puzzle,
  CalendarDays,
  Clock,
  Mail,
  MessagesSquare,
  Users,
  Contact,
  ClipboardList,
  Target,
  Flag,
  Bookmark,
  GraduationCap,
  Newspaper,
  NotebookPen,
  ShoppingCart,
  Wallet,
  Landmark,
  TrendingUp,
  Plane,
  MapPin,
  Sun,
  Moon,
  Headphones,
  Film,
  Gamepad2,
  Gift,
  Leaf,
  Mountain,
  Flame,
  Zap,
  KeyRound,
  Lock,
  HeartPulse,
  Dumbbell,
  Languages,
  Search,
  Network,
  Workflow,
  MapPinned,
  PenTool,
  Mic,
  Radio,
  Bell,
  Truck,
  ShoppingBag,
  Trophy
}

export const getFolderIcons = createLocalizedCatalog(() => {
  const icons = new Map<string, LucideIcon>(Object.entries(folderIcons))
  for (const { name, icon } of getRepoLucideIconOptions()) {
    if (name !== 'Code2' && name !== 'SquareTerminal') {
      icons.set(name, icon)
    }
  }
  return icons
})

/** A quiet wash of the folder's color behind its icon. */
export function folderTint(color: string | undefined): CSSProperties | undefined {
  return color
    ? { color, backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)` }
    : undefined
}

export function FolderGlyph({
  folder,
  className
}: {
  folder: Pick<BotFolder, 'icon' | 'color'>
  className?: string
}) {
  const { icon, color } = folder
  if (typeof icon !== 'string') {
    return (
      <RepoIconGlyph
        repoIcon={icon}
        iconClassName={icon.type === 'image' ? 'rounded-[22%] object-cover' : undefined}
        color={color}
        className={cn('size-4 shrink-0 text-base', className)}
      />
    )
  }
  return createElement(getFolderIcons().get(icon) ?? Layers, {
    className: cn('size-4 shrink-0', !color && 'text-muted-foreground', className),
    style: { color },
    'aria-hidden': true
  })
}
export type FolderAction =
  | { kind: 'new'; keys: readonly string[] }
  | { kind: 'rename' | 'icon' | 'delete' | 'add'; folder: BotFolder }

export type FolderMoves = {
  layout: FolderLayout
  edit: (action: FolderAction) => void
  move: (keys: readonly string[], id: string | null) => void
}

export const FolderMenuContext = createContext<
  | (FolderMoves & {
      rootIds: readonly string[]
      manualOrder?: readonly string[]
      newBot?: (folderId: string) => void
      pins: PinMenu | null
    })
  | null
>(null)

/** Null where Pinned is not shown. */
type PinMenu = {
  listed: readonly string[]
  own: ReadonlySet<string> | undefined
  /** The folder a separate pin is filed in, though it is drawn in Pinned. */
  filedIn: (id: string) => string | undefined
  toggle: (id: string) => void
  shift: (id: string, step: number) => void
}

export function PinItem({ id, Item }: { id: string; Item: React.ElementType }) {
  const pins = useContext(FolderMenuContext)?.pins
  const t = useTranslate()
  return pins ? (
    <Item onSelect={() => pins.toggle(id)}>
      {isBotPin(id) ? <PinOff /> : <Pin />}
      {isBotPin(id)
        ? t('auto.components.sidebar.WorktreeContextMenu.697d0f6e1b', 'Unpin')
        : t('auto.components.sidebar.WorktreeContextMenu.3baa7d6507', 'Pin')}
    </Item>
  ) : null
}

/** Alt with an up or down arrow moves the pin, but only from its own name, the first in its row, or the box around one that can't be edited. */
export function movePinByKey(event: React.KeyboardEvent, pins: PinMenu | null, id: string): void {
  const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
  if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return
  }
  const title = event.currentTarget.querySelector('[data-worktree-title-inline-rename]')
  const stop = title ? title.closest('[tabindex="0"]') : event.currentTarget
  if (event.target === stop && pins?.listed.includes(id)) {
    event.preventDefault()
    pins.shift(id, step)
  }
}

/** One row's pin and folder items. A selection has no pin items. */
export function MoveToBotFolder({ keys }: { keys: readonly string[] }) {
  const menu = useContext(FolderMenuContext)
  const pins = menu?.pins
  const t = useTranslate()
  const id = keys.length === 1 ? keys[0]! : ''
  const at = pins?.listed.indexOf(id) ?? -1
  const alt = getShortcutPlatform() === 'darwin' ? '⌥' : 'Alt+'
  const move = (step: number, icon: React.ReactNode, label: string, arrow: string) => (
    <ContextMenuItem disabled={!pins?.listed[at + step]} onSelect={() => pins?.shift(id, step)}>
      {icon}
      {label}
      <ContextMenuShortcut>{alt + arrow}</ContextMenuShortcut>
    </ContextMenuItem>
  )
  return (
    <>
      {id && <PinItem id={id} Item={ContextMenuItem} />}
      {at !== -1 && move(-1, <ArrowUp />, t('bots.folders.up', 'Move up'), '↑')}
      {at !== -1 && move(1, <ArrowDown />, t('bots.folders.down', 'Move down'), '↓')}
      {menu && <FolderSubmenu menu={menu} keys={keys} />}
    </>
  )
}

const contextParts = {
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator
}
const dropdownParts = {
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator
}

export function FolderSubmenu({
  menu,
  keys,
  kind = 'context'
}: {
  menu: FolderMoves
  keys: readonly string[]
  kind?: 'context' | 'dropdown'
}) {
  const t = useTranslate()
  const { Sub, SubTrigger, SubContent, Item, Separator } =
    kind === 'context' ? contextParts : dropdownParts
  const selected = new Set(keys)
  const inFolder = menu.layout.folders.some((f) => f.keys.some((key) => selected.has(key)))
  return (
    <Sub>
      <SubTrigger>
        <FolderInput />
        {t('bots.folders.move', 'Move to folder')}
      </SubTrigger>
      <SubContent className="w-52">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          <Item onSelect={() => menu.edit({ kind: 'new', keys })}>
            <FolderPlus />
            {t('bots.folders.new', 'New folder')}
          </Item>
          {inFolder && (
            <Item onSelect={() => menu.move(keys, null)}>
              <FolderMinus />
              {t('bots.folders.none', 'No folder')}
            </Item>
          )}
          {menu.layout.folders.length > 0 && <Separator className="mx-0" />}
          {menu.layout.folders.map((f) => {
            const current = f.keys.filter((key) => selected.has(key)).length === keys.length
            return (
              <Item key={f.id} disabled={current} onSelect={() => menu.move(keys, f.id)}>
                <FolderGlyph folder={f} />
                <span className="min-w-0 flex-1 truncate" title={f.name}>
                  {f.name}
                </span>
                {current && <Check />}
              </Item>
            )
          })}
        </div>
      </SubContent>
    </Sub>
  )
}
