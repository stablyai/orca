import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { openAddToChatMenuAt } from '@/components/native-chat/selection-quotes/add-to-chat-point-menu'
import {
  nativeChatNotesText,
  type NativeChatMediaNote
} from '@/components/native-chat/media/notes/native-chat-media-notes'
import { copyNativeChatNotesText } from '@/components/native-chat/media/notes/native-chat-notes-copy'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useActiveEditorTransientDraft } from '@/components/diff-comments/active-diff-comment-drafts'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import { BinaryFileDefaultAppButton } from './BinaryFileDefaultAppButton'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  mediaPlaybackStateCache,
  mediaVolumePreference,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'

const tabNotes = new EditorViewStateCache<readonly NativeChatMediaNote[]>()

const VideoNotesViewer = lazy(async () => ({
  default: (await import('@/components/native-chat/media/notes/NativeChatMediaViewer'))
    .NativeChatMediaViewer
}))

function withPosition(note: NativeChatMediaNote): NativeChatMediaNote {
  const { mark } = note
  const point = (x: number, y: number): string =>
    `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%)`
  const start = point(mark.x, mark.y)
  const position =
    mark.kind === 'pin'
      ? `pin at ${start}`
      : `box from ${start} to ${point(mark.x + mark.width, mark.y + mark.height)}`
  return { ...note, text: `[${position}] ${note.text}` }
}

export default function MediaViewer({
  src,
  mimeType,
  filePath,
  worktreeId,
  source,
  playbackCacheKey = null,
  viewStateOwner
}: {
  src: string
  mimeType: string
  filePath: string
  worktreeId?: string
  /** Where the bytes were read from; a remote file is downloaded before the default app opens it. */
  source?: RuntimeFileReadArgs
  playbackCacheKey?: string | null
  viewStateOwner?: EditorTabViewStateOwner
}): React.JSX.Element {
  const t = useTranslate()
  const containerRef = useRef<HTMLDivElement>(null)
  const mediaRef = useRef<HTMLMediaElement>(null)
  const [failed, setFailed] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const audio = mimeType.startsWith('audio/')
  const [notes, setNotes] = useState<readonly NativeChatMediaNote[]>(
    () => (!audio && playbackCacheKey && tabNotes.get(playbackCacheKey)) || []
  )
  const saveNotes = (next: readonly NativeChatMediaNote[]): void => {
    setNotes(next)
    if (playbackCacheKey && viewStateOwner) {
      // Keep notes through parking, with zero entries retained after the owning tab closes.
      setWithLRU(tabNotes, playbackCacheKey, next, 0, viewStateOwner)
    }
  }
  const [tabPlayer, setTabPlayer] = useState<HTMLMediaElement | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const canAnnotate =
    worktreeId !== undefined && !audio && !failed && !window.matchMedia('(pointer: coarse)').matches
  const showDefaultApp = source && !isPairedWebClientWindow()
  useActiveEditorTransientDraft(isPlaying || Boolean(tabPlayer), containerRef)
  useEffect(() => {
    const media = mediaRef.current
    if (!media) {
      return
    }
    const syncPlaying = (): void => {
      setIsPlaying(!media.paused && !media.ended)
    }
    syncPlaying()
    let lastSyncedVolume = { ...mediaVolumePreference }
    media.volume = lastSyncedVolume.volume
    media.muted = lastSyncedVolume.muted
    const saveVolume = (): void => {
      lastSyncedVolume = { volume: media.volume, muted: media.muted }
      Object.assign(mediaVolumePreference, lastSyncedVolume)
    }
    // Loading a source resets playbackRate to defaultPlaybackRate, so speed is restored with position.
    const restorePlayback = (): void => {
      const saved = playbackCacheKey ? mediaPlaybackStateCache.get(playbackCacheKey) : undefined
      if (!saved) {
        return
      }
      media.playbackRate = saved.playbackRate
      // Unfinalized recordings such as screen-captured WebM report Infinity and cannot seek reliably.
      if (Number.isFinite(media.duration)) {
        media.currentTime = Math.min(saved.currentTime, media.duration)
      }
    }
    media.addEventListener('volumechange', saveVolume)
    media.addEventListener('loadedmetadata', restorePlayback, { once: true })
    media.addEventListener('play', syncPlaying)
    media.addEventListener('playing', syncPlaying)
    media.addEventListener('pause', syncPlaying)
    media.addEventListener('ended', syncPlaying)
    // Strict Mode replays cleanup while retaining the DOM element.
    media.src = src
    return () => {
      media.removeEventListener('volumechange', saveVolume)
      media.removeEventListener('loadedmetadata', restorePlayback)
      media.removeEventListener('play', syncPlaying)
      media.removeEventListener('playing', syncPlaying)
      media.removeEventListener('pause', syncPlaying)
      media.removeEventListener('ended', syncPlaying)
      setIsPlaying(false)
      // volumechange is queued, so a change made right before leaving may not have fired yet.
      if (media.volume !== lastSyncedVolume.volume || media.muted !== lastSyncedVolume.muted) {
        saveVolume()
      }
      // NaN duration means metadata never loaded, so currentTime and playbackRate are still defaults.
      if (playbackCacheKey && !Number.isNaN(media.duration)) {
        setWithLRU(
          mediaPlaybackStateCache,
          playbackCacheKey,
          {
            currentTime: media.ended ? 0 : media.currentTime,
            playbackRate: media.playbackRate
          },
          undefined,
          viewStateOwner
        )
      }
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
  }, [src, playbackCacheKey, viewStateOwner])

  const playerProps = {
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    src,
    controls: true,
    preload: 'metadata',
    'aria-label': filePath.split(/[/\\]/).pop() || filePath,
    onError: (): void => setFailed(true)
  }
  return (
    <div
      ref={containerRef}
      className="flex h-full min-h-0 flex-col bg-background"
      data-orca-media-viewer
    >
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {failed ? (
          <p className="text-sm text-muted-foreground" role="alert">
            {t(
              'mediaPreview.unavailable',
              'Unable to play this media file. The file may be unavailable or use an unsupported codec.'
            )}
          </p>
        ) : audio ? (
          <audio {...playerProps} className="w-full max-w-lg" />
        ) : (
          <video
            {...playerProps}
            hidden={Boolean(tabPlayer)}
            playsInline
            className="max-h-full max-w-full"
          />
        )}
      </div>
      {(canAnnotate || showDefaultApp) && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
          {canAnnotate && (
            <Button
              ref={opener}
              variant="outline"
              size="sm"
              onClick={() => {
                const media = mediaRef.current
                if (media) {
                  media.pause()
                  setTabPlayer(media)
                }
              }}
            >
              {notes.length
                ? t('mediaPreview.notesCount', 'Notes ({{count}})', { count: notes.length })
                : t('components.native-chat.notes.annotate', 'Annotate')}
            </Button>
          )}
          {notes.length > 0 && worktreeId !== undefined && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  if (await copyNativeChatNotesText(filePath, notes.map(withPosition))) {
                    toast.success(t('components.native-chat.copyMessage.copied', 'Copied'))
                  } else {
                    toast.error(
                      t('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
                    )
                  }
                }}
              >
                {t('components.native-chat.notes.copyNotes', 'Copy notes')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={(event) => {
                  const { left, bottom } = event.currentTarget.getBoundingClientRect()
                  openAddToChatMenuAt({
                    worktreeId,
                    quote: nativeChatNotesText(filePath, notes.map(withPosition), null),
                    launchSource: 'notes_send',
                    x: left,
                    y: bottom
                  })
                }}
              >
                {t('components.native-chat.addSelectionToChat', 'Add to chat')}
              </Button>
            </>
          )}
          {showDefaultApp && <BinaryFileDefaultAppButton source={source} />}
        </div>
      )}
      {tabPlayer && (
        <Suspense fallback={null}>
          <VideoNotesViewer
            open
            kind="video"
            startAnnotating
            src={src}
            title={playerProps['aria-label']}
            source={{ path: filePath }}
            opener={opener}
            initialNotes={notes}
            videoTab={{ player: tabPlayer, onSave: saveNotes }}
            onOpenChange={(open) => {
              if (!open) {
                setTabPlayer(null)
              }
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
