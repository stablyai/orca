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
  CornerUpLeft,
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
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { botFolderId, botFolderKey, isBotFolderKey } from '../../../../shared/bots/bot-folder-tree'
import {
  botFolderPath,
  indexBotFolders,
  listBotFolders,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'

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
  | { kind: 'new'; keys: readonly string[]; parentId?: string }
  | { kind: 'rename' | 'icon' | 'delete' | 'add'; folder: BotFolder }

export const FolderMenuContext = createContext<{
  layout: FolderLayout
  manualOrder?: readonly string[]
  edit: (action: FolderAction) => void
  move: (keys: readonly string[], id: string | null) => void
  moveUp: (keys: readonly string[], parentId: string) => void
} | null>(null)

export function MoveToBotFolder({
  keys,
  context = true
}: {
  keys: readonly string[]
  context?: boolean
}) {
  const menu = useContext(FolderMenuContext)
  const t = useTranslate()
  if (!menu || !keys.length) {
    return null
  }
  const { byKey } = indexBotFolders(menu.layout.folders)
  const parents = keys.map((key) => byKey.get(key))
  const parent = parents[0]
  const sharedParent = parent && parents.every((folder) => folder === parent) ? parent : undefined
  const movingFolders = new Set(keys.filter(isBotFolderKey).map(botFolderId))
  const destinations = listBotFolders(menu.layout).filter(
    ({ folder }) =>
      !movingFolders.has(folder.id) &&
      !botFolderPath(byKey, botFolderKey(folder.id)).some((ancestor) =>
        movingFolders.has(ancestor.id)
      )
  )
  const Sub = context ? ContextMenuSub : DropdownMenuSub
  const Trigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const Content = context ? ContextMenuSubContent : DropdownMenuSubContent
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  if (movingFolders.size && !destinations.length && !sharedParent) {
    return null
  }
  return (
    <Sub>
      <Trigger>
        <FolderInput />
        {t('bots.folders.move', 'Move to folder')}
      </Trigger>
      <Content className="w-52">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          {movingFolders.size === 0 && (
            <Item onSelect={() => menu.edit({ kind: 'new', keys })}>
              <FolderPlus />
              {t('bots.folders.new', 'New folder')}
            </Item>
          )}
          {sharedParent && byKey.has(botFolderKey(sharedParent.id)) && (
            <Item onSelect={() => menu.moveUp(keys, sharedParent.id)}>
              <CornerUpLeft />
              {t('bots.folders.upLevel', 'Move up one level')}
            </Item>
          )}
          {parents.some(Boolean) && (
            <Item onSelect={() => menu.move(keys, null)}>
              <FolderMinus />
              {movingFolders.size
                ? t('bots.folders.topLevel', 'Move to top level')
                : t('bots.folders.none', 'No folder')}
            </Item>
          )}
          {destinations.length > 0 && (!movingFolders.size || sharedParent) && (
            <Separator className="mx-0" />
          )}
          {destinations.map(({ folder, depth }) => {
            const current = folder === sharedParent
            return (
              <Item
                key={folder.id}
                disabled={current}
                style={
                  depth > 0
                    ? { paddingInlineStart: `${0.5 + Math.min(depth, 5) * 0.75}rem` }
                    : undefined
                }
                onSelect={() => menu.move(keys, folder.id)}
              >
                <FolderGlyph folder={folder} />
                <span className="min-w-0 flex-1 truncate" title={folder.name}>
                  {folder.name}
                </span>
                {current && <Check />}
              </Item>
            )
          })}
        </div>
      </Content>
    </Sub>
  )
}
