import {
  Activity,
  BarChart3,
  Bell,
  Book,
  Bot,
  Bug,
  Calendar,
  Cloud,
  Code,
  Database,
  FileText,
  Folder,
  Globe,
  HardDrive,
  Key,
  Layers,
  Link,
  Mail,
  Map as MapIcon,
  MapPin,
  MessageSquare,
  Plug,
  Puzzle,
  Rocket,
  Search,
  Settings,
  Shield,
  Sparkles,
  Star,
  Table,
  Terminal,
  Wrench,
  Zap,
  type LucideIcon
} from 'lucide-react'

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const GLYPHS = new Map<string, LucideIcon>([
  ['activity', Activity],
  ['barchart', BarChart3],
  ['barchart3', BarChart3],
  ['bell', Bell],
  ['book', Book],
  ['bot', Bot],
  ['bug', Bug],
  ['calendar', Calendar],
  ['chartbar', BarChart3],
  ['cloud', Cloud],
  ['code', Code],
  ['database', Database],
  ['drive', HardDrive],
  ['filetext', FileText],
  ['folder', Folder],
  ['globe', Globe],
  ['gmail', Mail],
  ['harddrive', HardDrive],
  ['key', Key],
  ['layers', Layers],
  ['link', Link],
  ['mail', Mail],
  ['map', MapIcon],
  ['mappin', MapPin],
  ['messagesquare', MessageSquare],
  ['plug', Plug],
  ['puzzle', Puzzle],
  ['rocket', Rocket],
  ['search', Search],
  ['settings', Settings],
  ['sheet', Table],
  ['shield', Shield],
  ['sparkles', Sparkles],
  ['star', Star],
  ['table', Table],
  ['terminal', Terminal],
  ['wrench', Wrench],
  ['zap', Zap]
])

export function botToolIconGlyph(name: string): LucideIcon | null {
  return GLYPHS.get(normalize(name)) ?? null
}

export function hasBotToolIconGlyph(name: string): boolean {
  return GLYPHS.has(normalize(name))
}
