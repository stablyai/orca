import { Suspense, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { RepositoryIconColorSection } from '../settings/repository/identity/RepositoryIconColorSection'
import { IconTile } from '../repo/project-peek/ProjectIconStylePanels'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../shared/repository/appearance/repo-badge-color'
import {
  sanitizeRepoMonogramText,
  sanitizeRepoIcon
} from '../../../../shared/repository/appearance/repo-icon'
import { suggestRepoMonogram } from '../../../../shared/repository/appearance/repo-monogram'
import { FolderGlyph, getFolderIcons } from './BotFolderMenu'
import type { BotFolder, FolderIcon } from './bot-sidebar-folders'

const EmojiPicker = lazyWithRetry(
  () =>
    import('../settings/repository/identity/RepositoryIconEmojiPicker').then((m) => ({
      default: m.RepositoryIconEmojiPicker
    })),
  { reloadKey: 'repo-icon-emoji-picker' }
)

type Appearance = Pick<BotFolder, 'icon' | 'color'>
function tabOf(icon: FolderIcon) {
  return typeof icon === 'string' ? 'icon' : icon.type
}

// Store only a small raster thumbnail in the device's sidebar preference.
async function thumbnail(file: File) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size > 10 * 1024 * 1024
  ) {
    return null
  }
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(64 / bitmap.width, 64 / bitmap.height, 1)
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return null
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return sanitizeRepoIcon({ type: 'image', source: 'upload', src: canvas.toDataURL('image/png') })
  } finally {
    bitmap.close()
  }
}

export function BotFolderIconPicker({
  name,
  appearance,
  onChange,
  loading,
  onLoading
}: {
  name: string
  appearance: Appearance
  onChange: (value: Appearance) => void
  loading: boolean
  onLoading: (value: boolean) => void
}) {
  const t = useTranslate()
  const { icon, color } = appearance
  const [tab, setTab] = useState(tabOf(icon))
  const [draft, setDraft] = useState<string | null>(null)
  const original = useRef<FolderIcon | null>(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const suggestion = sanitizeRepoMonogramText(suggestRepoMonogram(name))
  const letters = typeof icon !== 'string' && icon.type === 'letters' ? icon.text : ''
  const image = typeof icon !== 'string' && icon.type === 'image'
  const emoji = typeof icon !== 'string' && icon.type === 'emoji' ? icon.emoji : ''
  const select = (value: FolderIcon) => onChange({ icon: value, color })
  const upload = async (file: File) => {
    setError(false)
    onLoading(true)
    try {
      const image = await thumbnail(file)
      if (image?.type === 'image') {
        select(image)
      } else {
        setError(true)
      }
    } catch {
      setError(true)
    } finally {
      onLoading(false)
    }
  }
  const colors = (
    <RepositoryIconColorSection
      compact
      noColorLabel={t('bots.folders.noColor', 'No color')}
      badgeColor={color}
      onBadgeColorChange={(value) =>
        onChange({ icon, color: value === DEFAULT_REPO_BADGE_COLOR ? undefined : value })
      }
    />
  )
  return (
    <Tabs
      className="gap-3"
      value={tab}
      onValueChange={(value) => {
        if (value === 'letters' || value === 'icon' || value === 'emoji' || value === 'image') {
          setTab(value)
          if (value === 'letters' && !letters && suggestion) {
            original.current = icon
            select({ type: 'letters', text: suggestion })
          } else if (value !== 'letters' && original.current !== null) {
            select(original.current)
            original.current = null
          }
        }
      }}
    >
      <TabsList size="segmented" className="w-full">
        <TabsTrigger disabled={loading} value="icon">
          {t('auto.components.settings.RepositoryIconPicker.b2d7fd2116', 'Icon')}
        </TabsTrigger>
        <TabsTrigger disabled={loading} value="emoji">
          {t('auto.components.settings.RepositoryIconPicker.c490787d24', 'Emoji')}
        </TabsTrigger>
        <TabsTrigger disabled={loading} value="letters">
          {t('auto.components.repo.ProjectPeek.styleLetters', 'Letters')}
        </TabsTrigger>
        <TabsTrigger disabled={loading} value="image">
          {t('auto.components.repo.ProjectPeek.styleImage', 'Image')}
        </TabsTrigger>
      </TabsList>
      {/* One height for every tab, so switching never moves the tabs or the footer. */}
      <div className="h-[220px]">
        <TabsContent value="icon" className="flex h-full flex-col gap-3">
          {colors}
          <div className="scrollbar-sleek -mx-1 grid min-h-0 flex-1 auto-rows-min grid-cols-9 justify-items-center gap-1 overflow-y-auto px-1.5 py-1">
            {Array.from(getFolderIcons(), ([label, Icon]) => (
              <IconTile
                key={label}
                label={label}
                selected={icon === label}
                onClick={() => select(label)}
              >
                <Icon
                  className={cn('size-4', !color && 'text-muted-foreground')}
                  style={{ color }}
                />
              </IconTile>
            ))}
          </div>
        </TabsContent>
        <TabsContent
          value="emoji"
          className="h-full"
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              event.target instanceof HTMLInputElement &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault()
            }
          }}
        >
          <Suspense fallback={null}>
            <EmojiPicker
              compact
              selectedEmoji={emoji}
              onSetIcon={(value) => {
                if (value?.type === 'emoji') {
                  select(value)
                }
              }}
            />
          </Suspense>
        </TabsContent>
        <TabsContent value="letters" className="flex h-full flex-col gap-3">
          {colors}
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
            <Input
              value={draft ?? letters}
              onFocus={(event) => event.currentTarget.select()}
              className="size-20 rounded-lg px-0 text-center text-3xl font-semibold md:text-3xl"
              aria-label={t('auto.components.repo.ProjectPeek.lettersInput', 'Up to 2 letters')}
              onChange={(event) => {
                const text = sanitizeRepoMonogramText(event.target.value.toLocaleUpperCase())
                setDraft(text ?? '')
                if (text) {
                  original.current = null
                  select({ type: 'letters', text })
                }
              }}
              onBlur={() => setDraft(null)}
            />
            <span aria-hidden className="text-xs text-muted-foreground">
              {t('auto.components.repo.ProjectPeek.lettersInput', 'Up to 2 letters')}
            </span>
          </div>
        </TabsContent>
        <TabsContent value="image" className="h-full">
          <input
            ref={input}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                void upload(file)
              }
            }}
          />
          <button
            type="button"
            disabled={loading}
            className={cn(
              'flex size-full flex-col items-center justify-center gap-3 rounded-md border border-border px-6 text-center outline-none transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 *:pointer-events-none',
              dragging && 'border-ring bg-accent text-accent-foreground'
            )}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) {
                return
              }
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = loading ? 'none' : 'copy'
              setDragging(!loading)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setDragging(false)
              const file = event.dataTransfer.files[0]
              if (file && !loading) {
                void upload(file)
              }
            }}
            onClick={() => input.current?.click()}
          >
            {image ? (
              <FolderGlyph folder={appearance} className="size-14" />
            ) : (
              <Upload className="size-5 text-muted-foreground" />
            )}
            <span className="flex flex-col gap-1">
              <span className="text-sm font-medium">
                {image
                  ? t('bots.folders.dropReplace', 'Drop or click to replace image')
                  : t('bots.folders.dropImage', 'Drop an image or click to choose')}
              </span>
              {error ? (
                <span role="alert" className="text-xs text-destructive">
                  {t('bots.folders.imageError', 'Could not load this image. Try a different file.')}
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t('bots.folders.formats', 'PNG, JPEG or WebP, up to 10 MB')}
                </span>
              )}
            </span>
          </button>
        </TabsContent>
      </div>
    </Tabs>
  )
}
