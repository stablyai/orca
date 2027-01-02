// A comment's images, fitted to the card: one at its own size, two side by side, more in rows of three,
// read from the bot's host. One or two carry user-supplied filenames outside chat.
// Past six, show five and a "+N" tile. The viewer checks folded images on demand.
import { useCallback, useContext, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { BotItemCommentImage } from '../../../../../../shared/bots/items/bot-items'
import {
  isBotItemInlineEligibleImage,
  matchBotItemCommentImage,
  parseBotItemImageMarkerDestination
} from '#shared/bots/bot-item-inline-images'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import { isNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { classifyRemoteChatImageUrl } from '#shared/native-chat/media/remote-chat-image-url'
import {
  useNativeChatLinkActionRequest,
  useNativeChatLinkClick
} from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { useBotItemLinkOpened } from '../links/bot-item-link-opened'
import {
  isBotItemLinkedImageInteractive,
  runBotItemLinkedImageInteraction,
  type BotItemLinkedImageSurface
} from './bot-item-linked-image-action'
import {
  NativeChatImageTile,
  NativeChatImageViewer
} from '../../../native-chat/media/images/NativeChatImageAttachments'
import {
  useNativeChatImagePreviews,
  type TilePreview
} from '../../../native-chat/media/images/native-chat-image-original'
import { useNativeChatStagedScopePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  LOCAL_STAGED_IMAGE_CONTEXT,
  transcriptImageTiles,
  type ImageRef
} from '../../../native-chat/media/images/transcript-image-source'
import { NativeChatMarkdownImageLinkContext } from '@/components/native-chat/media/images/native-chat-markdown-image-link-context'
import { NativeChatMarkdownImageOwnerContext } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'

const SHOWN = 5

const LAYOUT = {
  one: {
    grid: 'grid-cols-1 justify-items-start',
    tile: 'min-h-20 min-w-20 max-w-full',
    image: 'block h-auto max-h-[218px] w-auto max-w-full'
  },
  two: {
    grid: 'grid-cols-2',
    tile: 'aspect-[4/3] w-full overflow-hidden',
    image: 'size-full object-cover object-left-top'
  },
  many: {
    grid: 'grid-cols-3',
    tile: 'aspect-square w-full overflow-hidden',
    image: 'size-full object-cover object-left-top'
  }
} as const

type CommentImageTileEntry = {
  block: ImageRef
  key: string
  index: number
}

export type BotItemCommentImageGalleryHandle = {
  runtimeContext: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  register: TilePreview['register']
  tileByPath: ReadonlyMap<string, CommentImageTileEntry>
  open: (path: string) => void
}

export type BotItemCommentImageGallery = {
  handle: BotItemCommentImageGalleryHandle
  viewerElement: React.JSX.Element
}

function useLinkedMarkdownImageHrefAction(surface: BotItemLinkedImageSurface): {
  linkedHref: string | undefined
  handleClick: ((event: MouseEvent<HTMLElement>) => void) | undefined
  handleAuxClick: ((event: MouseEvent<HTMLElement>) => void) | undefined
} {
  const linkedHref = useContext(NativeChatMarkdownImageLinkContext)?.trim() || undefined
  const onLinkClick = useNativeChatLinkClick()
  const linkActionHost = useNativeChatLinkActionRequest()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const onLinkOpened = useBotItemLinkOpened()
  const interactive = isBotItemLinkedImageInteractive(linkedHref, Boolean(onLinkClick))

  const handleClick = useCallback(
    (event: MouseEvent<HTMLElement>) =>
      runBotItemLinkedImageInteraction({
        href: linkedHref,
        surface,
        interaction: 'click',
        event,
        onLinkClick,
        linkActionHost,
        owner,
        onLinkOpened
      }),
    [linkActionHost, linkedHref, onLinkClick, onLinkOpened, owner, surface]
  )

  const handleAuxClick = useCallback(
    (event: MouseEvent<HTMLElement>) =>
      runBotItemLinkedImageInteraction({
        href: linkedHref,
        surface,
        interaction: 'auxclick',
        event,
        onLinkClick,
        linkActionHost,
        owner,
        onLinkOpened
      }),
    [linkActionHost, linkedHref, onLinkClick, onLinkOpened, owner, surface]
  )

  return {
    linkedHref,
    handleClick: interactive ? handleClick : undefined,
    handleAuxClick: interactive ? handleAuxClick : undefined
  }
}

function BotItemInlineImageFrame({ children }: { children: ReactNode }): React.JSX.Element {
  const { handleClick, handleAuxClick } = useLinkedMarkdownImageHrefAction('tile')
  return (
    <span
      data-bot-item-inline-image=""
      className="my-1.5 inline-block max-w-full align-top"
      onClickCapture={handleClick}
      onAuxClick={handleAuxClick}
    >
      {children}
    </span>
  )
}

function BotItemInlineImageChip({
  label,
  attribute
}: {
  label: string
  attribute: 'data-bot-item-inline-image-collapsed' | 'data-bot-item-inline-image-fallback'
}): React.JSX.Element {
  const { linkedHref, handleClick, handleAuxClick } = useLinkedMarkdownImageHrefAction('chip')
  const baseClass =
    'inline-flex max-w-full items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-px align-baseline text-xs text-muted-foreground'
  if (handleClick) {
    return (
      <button
        type="button"
        {...{ [attribute]: '' }}
        title={linkedHref}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        className={cn(
          baseClass,
          'cursor-pointer transition-colors hover:border-ring hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        )}
      >
        <ImageIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    )
  }
  return (
    <span {...{ [attribute]: '' }} className={baseClass}>
      <ImageIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  )
}

export function useBotItemCommentImageGallery(
  images: readonly BotItemCommentImage[],
  stagedScope?: string | null,
  enabled = true
): BotItemCommentImageGallery {
  const runtimeContext = useContext(NativeChatMarkdownImageOwnerContext)?.runtimeContext ?? null
  const staged = useNativeChatStagedScopePaths(stagedScope)
  const blocks = useMemo<ImageRef[]>(
    () =>
      images.map(({ path, name }) => ({
        type: 'image-ref' as const,
        path,
        alt: isNativeChatPastedImagePath(name) ? undefined : name
      })),
    [images]
  )
  const tiles = useMemo(
    () =>
      enabled
        ? transcriptImageTiles(
            blocks,
            (block) =>
              runtimeContext ??
              (block.path && staged.has(block.path) ? LOCAL_STAGED_IMAGE_CONTEXT : null)
          )
        : [],
    [blocks, enabled, runtimeContext, staged]
  )
  const tileByPath = useMemo(() => {
    const map = new Map<string, CommentImageTileEntry>()
    tiles.forEach(({ block, key }, index) => {
      if (block.path && !map.has(block.path)) {
        map.set(block.path, { block, key, index })
      }
    })
    return map
  }, [tiles])
  const { register, setViewing, viewer } = useNativeChatImagePreviews(tiles)
  const open = useCallback(
    (path: string) => {
      const entry = tileByPath.get(path)
      if (entry) {
        setViewing(entry.index)
      }
    },
    [setViewing, tileByPath]
  )
  const handle = useMemo<BotItemCommentImageGalleryHandle>(
    () => ({
      runtimeContext,
      stagedScope,
      register,
      tileByPath,
      open
    }),
    [open, register, runtimeContext, stagedScope, tileByPath]
  )
  const viewerElement = (
    <NativeChatImageViewer {...viewer} runtimeContext={runtimeContext} stagedScope={stagedScope} />
  )
  return { handle, viewerElement }
}

/** Resolves Markdown images strictly against this comment's own attachments; unmatched local paths
 *  never fall through to workspace file reads. */
export function renderBotItemCommentMarkdownImage({
  src,
  alt,
  images,
  gallery,
  stagedPaths,
  collapsed = false
}: {
  src?: string
  alt?: string
  images: readonly BotItemCommentImage[]
  gallery: BotItemCommentImageGalleryHandle
  stagedPaths?: ReadonlySet<string>
  collapsed?: boolean
}): ReactNode {
  const rawSrc = src?.trim() ?? ''
  const trimmedAlt = alt?.trim() ?? ''
  if (!rawSrc) {
    return trimmedAlt ? (
      <BotItemInlineImageChip label={trimmedAlt} attribute="data-bot-item-inline-image-fallback" />
    ) : null
  }
  // Never resolve rewritten file: URIs or synthetic link-preview nodes, and never leak internal hrefs.
  if (isNativeChatFileHref(rawSrc)) {
    return trimmedAlt ? (
      <BotItemInlineImageChip label={trimmedAlt} attribute="data-bot-item-inline-image-fallback" />
    ) : null
  }
  const remote = classifyRemoteChatImageUrl(rawSrc)
  if (remote) {
    if (collapsed) {
      return (
        <BotItemInlineImageChip
          label={trimmedAlt || remote.displayHost}
          attribute="data-bot-item-inline-image-collapsed"
        />
      )
    }
    return undefined
  }
  const markerNumber = parseBotItemImageMarkerDestination(rawSrc)
  const markerImage = markerNumber !== null ? images[markerNumber - 1] : undefined
  const matched = markerImage
    ? isBotItemInlineEligibleImage(markerImage, stagedPaths)
      ? markerImage
      : null
    : matchBotItemCommentImage(rawSrc, images, stagedPaths)
  if (matched) {
    if (collapsed) {
      return (
        <BotItemInlineImageChip
          label={trimmedAlt || matched.name}
          attribute="data-bot-item-inline-image-collapsed"
        />
      )
    }
    const entry = gallery.tileByPath.get(matched.path)
    if (entry) {
      const tileBlock = trimmedAlt ? { ...entry.block, alt: trimmedAlt } : entry.block
      return (
        <BotItemInlineImageFrame>
          <NativeChatImageTile
            inline
            block={tileBlock}
            preview={{ key: entry.key, register: gallery.register }}
            runtimeContext={gallery.runtimeContext}
            stagedScope={gallery.stagedScope}
            onOpen={() => gallery.open(matched.path)}
            className="min-h-20 min-w-20 max-w-full"
            imageClassName="block h-auto max-h-[280px] w-auto max-w-full object-contain"
          />
        </BotItemInlineImageFrame>
      )
    }
  }
  return (
    <BotItemInlineImageChip
      label={trimmedAlt || rawSrc}
      attribute="data-bot-item-inline-image-fallback"
    />
  )
}

function BotItemCommentImagesGrid({
  images,
  inChat,
  gallery
}: {
  images: readonly BotItemCommentImage[]
  inChat: boolean
  gallery: BotItemCommentImageGalleryHandle
}): React.JSX.Element | null {
  const t = useTranslate()
  const [all, setAll] = useState(false)
  if (images.length === 0) {
    return null
  }
  const folded = images.length > SHOWN + 1 && !all
  const layout = images.length === 1 ? LAYOUT.one : images.length === 2 ? LAYOUT.two : LAYOUT.many
  const captioned = !inChat && images.length <= 2
  const more =
    'flex aspect-square w-full items-center justify-center rounded-md border border-border bg-chat-canvas text-xs text-muted-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <div
      className={cn('mt-1.5 grid gap-1.5 first:mt-0', layout.grid)}
      data-bot-item-comment-images=""
    >
      {images.map((image, index) => {
        if (folded && index >= SHOWN) {
          return null
        }
        const entry = gallery.tileByPath.get(image.path)
        if (!entry) {
          return null
        }
        return (
          <div key={entry.key} className="flex min-w-0 max-w-full flex-col gap-0.5">
            <NativeChatImageTile
              block={entry.block}
              preview={{ key: entry.key, register: gallery.register }}
              runtimeContext={gallery.runtimeContext}
              stagedScope={gallery.stagedScope}
              onOpen={() => gallery.open(image.path)}
              className={layout.tile}
              imageClassName={layout.image}
            />
            {captioned && entry.block.alt ? (
              <span className="truncate text-2xs text-muted-foreground">{entry.block.alt}</span>
            ) : null}
          </div>
        )
      })}
      {folded ? (
        <button type="button" className={more} onClick={() => setAll(true)}>
          +{images.length - SHOWN}
        </button>
      ) : images.length > SHOWN + 1 ? (
        <button type="button" className={more} onClick={() => setAll(false)}>
          {t('bots.items.comment.showLess', 'Show less')}
        </button>
      ) : null}
    </div>
  )
}

function StandaloneBotItemCommentImages({
  images,
  inChat,
  stagedScope
}: {
  images: readonly BotItemCommentImage[]
  inChat: boolean
  stagedScope?: string | null
}): React.JSX.Element | null {
  const gallery = useBotItemCommentImageGallery(images, stagedScope)
  if (images.length === 0) {
    return null
  }
  return (
    <>
      <BotItemCommentImagesGrid images={images} inChat={inChat} gallery={gallery.handle} />
      {gallery.viewerElement}
    </>
  )
}

export function BotItemCommentImages({
  images,
  inChat = false,
  stagedScope,
  gallery
}: {
  images: readonly BotItemCommentImage[]
  inChat?: boolean
  stagedScope?: string | null
  gallery?: BotItemCommentImageGalleryHandle
}): React.JSX.Element | null {
  if (gallery) {
    return <BotItemCommentImagesGrid images={images} inChat={inChat} gallery={gallery} />
  }
  return (
    <StandaloneBotItemCommentImages images={images} inChat={inChat} stagedScope={stagedScope} />
  )
}
