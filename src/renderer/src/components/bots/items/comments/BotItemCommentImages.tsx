// A comment's images, fitted to the card: one at its own size, two side by side, more in rows of three,
// read from the bot's host. One or two carry user-supplied filenames outside chat.
// Past six, show five and a "+N" tile. The viewer checks folded images on demand.
import { createContext, useContext, useMemo, useState, type RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemCommentImage } from '../../../../../../shared/bots/items/bot-items'
import { isNativeChatPastedImagePath } from '../../../../../../shared/native-chat/attachments/native-chat-image-label'
import {
  NativeChatImageTile,
  NativeChatImageViewer
} from '../../../native-chat/media/images/NativeChatImageAttachments'
import { useNativeChatImagePreviews } from '../../../native-chat/media/images/native-chat-image-original'
import { useNativeChatStagedScopePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  LOCAL_STAGED_IMAGE_CONTEXT,
  transcriptImageTiles
} from '../../../native-chat/media/images/transcript-image-source'
import { NativeChatMarkdownImageOwnerContext } from '../../../native-chat/media/images/native-chat-markdown-image-owner'

// Posted images belong to the open item's reply box, even when the panel sits inside a chat.
export const BotItemCommentNotesContext = createContext<
  RefObject<HTMLDivElement | null> | undefined
>(undefined)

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

export function BotItemCommentImages({
  images,
  inChat = false,
  stagedScope
}: {
  images: readonly BotItemCommentImage[]
  inChat?: boolean
  stagedScope?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const notesRoot = useContext(BotItemCommentNotesContext)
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
      {tiles.map(({ block, key }, index) => {
        if (folded && index >= SHOWN) {
          return null
        }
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
          +{images.length - SHOWN}
        </button>
      ) : images.length > SHOWN + 1 ? (
        <button type="button" className={more} onClick={() => setAll(false)}>
          {t('bots.items.comment.showLess', 'Show less')}
        </button>
      ) : null}
      <NativeChatImageViewer
        {...viewer}
        opener={inChat || stagedScope ? undefined : notesRoot}
        runtimeContext={runtimeContext}
        stagedScope={stagedScope}
      />
    </div>
  )
}
