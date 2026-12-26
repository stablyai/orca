// A comment's images, fitted to the card: one at its own size, two side by side, more in rows of three,
// read from the bot's host. One or two carry user-supplied filenames outside chat.
// Past six, show five and a "+N" tile. The viewer checks folded images on demand.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemCommentImage } from '../../../../../shared/bots/items/bot-items'
import { isNativeChatPastedImagePath } from '../../../../../shared/native-chat/attachments/native-chat-image-label'
import {
  NativeChatImageTile,
  NativeChatImageViewer
} from '../../native-chat/media/images/NativeChatImageAttachments'
import { useNativeChatImagePreviews } from '../../native-chat/media/images/native-chat-image-original'
import { useNativeChatStagedScopePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  LOCAL_STAGED_IMAGE_CONTEXT,
  transcriptImageTiles
} from '../../native-chat/media/images/transcript-image-source'
import { NativeChatMarkdownImageOwnerContext } from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { botItemInlineImages } from './bot-item-inline-images'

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

type MarkdownImageProps = { src?: string; alt?: string }
const InlineImage = createContext<{
  render: (props: MarkdownImageProps) => ReactNode
  resolve: (src: string | undefined) => number | undefined
} | null>(null)

export function BotItemInlineCommentImage(props: MarkdownImageProps): ReactNode {
  return useContext(InlineImage)?.render(props) ?? props.alt ?? null
}

export function useBotItemInlineImageResolver() {
  return useContext(InlineImage)?.resolve
}

export function BotItemCommentImageLabel({ alt }: MarkdownImageProps): ReactNode {
  return alt || null
}

export function BotItemCommentImages({
  images,
  inChat = false,
  stagedScope,
  inlineText = '',
  renderBody
}: {
  images: readonly BotItemCommentImage[]
  inChat?: boolean
  stagedScope?: string | null
  inlineText?: string
  renderBody?: (hasInlineImages: boolean) => ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const runtimeContext = useContext(NativeChatMarkdownImageOwnerContext)?.runtimeContext ?? null
  const [all, setAll] = useState(false)
  const blocks = useMemo(
    () =>
      images.map(({ path, name }) => ({
        type: 'image-ref' as const,
        path,
        alt: isNativeChatPastedImagePath(name) ? undefined : name
      })),
    [images]
  )
  const staged = useNativeChatStagedScopePaths(stagedScope)
  const tiles = transcriptImageTiles(
    blocks,
    (block) =>
      runtimeContext ?? (block.path && staged.has(block.path) ? LOCAL_STAGED_IMAGE_CONTEXT : null)
  )
  const { register, setViewing, viewer } = useNativeChatImagePreviews(tiles)
  const { resolve, remaining } = useMemo(
    () => botItemInlineImages(inlineText, images),
    [inlineText, images]
  )
  const renderInline = useCallback(
    ({ src, alt }: MarkdownImageProps): ReactNode => {
      const index = resolve(src)
      if (index === undefined) {
        return alt ?? null
      }
      const { block, key } = tiles[index]
      return (
        <NativeChatImageTile
          inline
          block={{ ...block, alt: alt || block.alt }}
          runtimeContext={runtimeContext}
          preview={{ key, register }}
          onOpen={() => setViewing(index)}
          className="my-0.5 max-w-full"
          imageClassName="block h-auto max-h-[218px] w-auto max-w-full"
        />
      )
    },
    [register, resolve, runtimeContext, setViewing, tiles]
  )
  const inlineImage = useMemo(() => ({ render: renderInline, resolve }), [renderInline, resolve])
  const count = remaining.length
  const folded = count > SHOWN + 1 && !all
  const layout = count === 1 ? LAYOUT.one : count === 2 ? LAYOUT.two : LAYOUT.many
  const captioned = !inChat && count <= 2
  const more =
    'flex aspect-square w-full items-center justify-center rounded-md border border-border bg-chat-canvas text-xs text-muted-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <>
      {renderBody ? (
        <InlineImage.Provider value={inlineImage}>
          {renderBody(count < images.length)}
        </InlineImage.Provider>
      ) : null}
      {count > 0 ? (
        <div
          className={cn('mt-1.5 grid gap-1.5 first:mt-0', layout.grid)}
          data-bot-item-comment-images=""
        >
          {(folded ? remaining.slice(0, SHOWN) : remaining).map((index) => {
            const { block, key } = tiles[index]
            return (
              <div key={key} className="flex min-w-0 max-w-full flex-col gap-0.5">
                <NativeChatImageTile
                  block={block}
                  preview={{ key, register }}
                  runtimeContext={runtimeContext}
                  stagedScope={stagedScope}
                  onOpen={() => setViewing(index)}
                  className={layout.tile}
                  imageClassName={layout.image}
                />
                {captioned && block.alt ? (
                  <span className="truncate text-2xs text-muted-foreground">{block.alt}</span>
                ) : null}
              </div>
            )
          })}
          {folded ? (
            <button type="button" className={more} onClick={() => setAll(true)}>
              +{count - SHOWN}
            </button>
          ) : count > SHOWN + 1 ? (
            <button type="button" className={more} onClick={() => setAll(false)}>
              {t('bots.items.comment.showLess', 'Show less')}
            </button>
          ) : null}
        </div>
      ) : null}
      {images.length > 0 ? (
        <NativeChatImageViewer
          {...viewer}
          runtimeContext={runtimeContext}
          stagedScope={stagedScope}
        />
      ) : null}
    </>
  )
}
