import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRepoLucideIconOptions, RepoIconGlyph } from '../repo/repo-icon'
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
  type LucideIcon
} from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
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

export const FolderMenuContext = createContext<{
  layout: FolderLayout
  rootIds: readonly string[]
  manualOrder?: readonly string[]
  edit: (action: FolderAction) => void
  move: (keys: readonly string[], id: string | null) => void
  openGroupChat?: (folder: BotFolder) => void
  groupChatBlockedReason?: (folder: BotFolder) => string | null
} | null>(null)

export function MoveToBotFolder({ keys }: { keys: readonly string[] }) {
  const menu = useContext(FolderMenuContext)
  const t = useTranslate()
  if (!menu) {
    return null
  }
  const selected = new Set(keys)
  const inFolder = menu.layout.folders.some((f) => f.keys.some((key) => selected.has(key)))
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <FolderInput />
        {t('bots.folders.move', 'Move to folder')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          <ContextMenuItem onSelect={() => menu.edit({ kind: 'new', keys })}>
            <FolderPlus />
            {t('bots.folders.new', 'New folder')}
          </ContextMenuItem>
          {inFolder && (
            <ContextMenuItem onSelect={() => menu.move(keys, null)}>
              <FolderMinus />
              {t('bots.folders.none', 'No folder')}
            </ContextMenuItem>
          )}
          {menu.layout.folders.length > 0 && <ContextMenuSeparator className="mx-0" />}
          {menu.layout.folders.map((f) => {
            const current = f.keys.filter((key) => selected.has(key)).length === keys.length
            return (
              <ContextMenuItem key={f.id} disabled={current} onSelect={() => menu.move(keys, f.id)}>
                <FolderGlyph folder={f} />
                <span className="min-w-0 flex-1 truncate" title={f.name}>
                  {f.name}
                </span>
                {current && <Check />}
              </ContextMenuItem>
            )
          })}
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
