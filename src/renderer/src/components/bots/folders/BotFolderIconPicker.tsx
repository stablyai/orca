import { Suspense, useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { softMarkColors } from '#shared/repository/appearance/repo-badge-color'
import { BotFolderColorRow } from './BotFolderColorRow'
import { sanitizeRepoMonogramText, sanitizeRepoIcon } from '#shared/repository/appearance/repo-icon'
import { suggestRepoMonogram } from '#shared/repository/appearance/repo-monogram'
import { PICKER_CONTENT_CLASS, PICKER_SCROLL_CLASS } from '@/components/ui/picker-scroll-class'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { FolderGlyph, folderTint, getFolderIcons } from './BotFolderMenu'
import type { BotFolder, FolderIcon } from './bot-sidebar-folders'

const EmojiPicker = lazyWithRetry(
  () =>
    import('../../settings/repository/identity/RepositoryIconEmojiPicker').then((m) => ({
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
  const awayRef = useRef(false)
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
    }
    onLoading(false)
  }
  const colors = (
    <BotFolderColorRow color={color} onChange={(value) => onChange({ icon, color: value })} />
  )
  const light = softMarkColors(color, 'light')
  const dark = softMarkColors(color, 'dark')
  const markColors: React.CSSProperties & Record<`--mark-${string}`, string> = {
    '--mark-bg-light': light.background,
    '--mark-bg-dark': dark.background,
    '--mark-fg-light': light.foreground,
    '--mark-fg-dark': dark.foreground
  }
  return (
    <Tabs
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
      <div className="h-[248px]">
        <TabsContent value="icon" className="flex h-full flex-col">
          <div className="mb-2">{colors}</div>
          <div className="@container -mr-5 min-h-0 flex-1">
            <div className={cn('h-full', PICKER_SCROLL_CLASS)}>
              <div
                className={cn(
                  'grid grid-cols-[repeat(9,minmax(0,2rem))] justify-between gap-y-1',
                  PICKER_CONTENT_CLASS
                )}
              >
                {Array.from(getFolderIcons(), ([label, Icon]) => (
                  <button
                    key={label}
                    type="button"
                    aria-label={label}
                    title={label}
                    aria-pressed={icon === label}
                    onClick={() => select(label)}
                    className={cn(
                      'flex size-8 max-w-full items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                      icon === label && 'bg-foreground/[0.08] text-foreground'
                    )}
                    style={icon === label ? folderTint(color) : undefined}
                  >
                    <Icon className="size-4.5" strokeWidth={1.75} />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </TabsContent>
        <TabsContent
          value="emoji"
          className="-mr-5 h-full"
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
              roomyHeight={248}
              selectedEmoji={emoji}
              onSetIcon={(value) => {
                if (value?.type === 'emoji') {
                  select(value)
                }
              }}
            />
          </Suspense>
        </TabsContent>
        <TabsContent value="letters" className="flex h-full flex-col">
          <div className="mb-2">{colors}</div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
            <Input
              value={draft ?? letters}
              placeholder={suggestion ?? undefined}
              onFocus={(event) => {
                if (!awayRef.current) {
                  event.currentTarget.select()
                }
                awayRef.current = false
              }}
              variant="monogram"
              style={markColors}
              aria-label={t('auto.components.repo.ProjectPeek.lettersInput', 'Up to 2 letters')}
              onChange={(event) => {
                const text = sanitizeRepoMonogramText(event.target.value.toLocaleUpperCase())
                setDraft(text ?? '')
                if (text) {
                  original.current = null
                  select({ type: 'letters', text })
                }
              }}
              onBlur={(event) =>
                runOnFieldLeave(
                  event.currentTarget,
                  () => {
                    awayRef.current = false
                    setDraft(null)
                  },
                  () => void (awayRef.current = true)
                )
              }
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
              'flex size-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-foreground/20 bg-foreground/[0.02] px-6 text-center outline-none transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 *:pointer-events-none',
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
              <FolderGlyph folder={appearance} className="size-20" />
            ) : (
              <span className="flex size-10 items-center justify-center rounded-full bg-foreground/[0.06]">
                <ImagePlus className="size-5 text-muted-foreground" />
              </span>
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
