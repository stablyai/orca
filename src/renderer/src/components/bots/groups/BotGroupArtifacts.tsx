import { useMemo, useState } from 'react'
import { File, FileAudio, FileImage, Files, FileText, FileVideo, MessageSquare } from 'lucide-react'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import type { BotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { resolveNativeChatFileLink } from '@/components/native-chat/links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { useNativeChatExplicitFileOpener } from '@/components/native-chat/links/actions/use-native-chat-file-link-click'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { basename } from '@/lib/path'
import { useNow } from '@/lib/window-activity/use-now'
import { groupRoomArtifacts, type GroupArtifact } from './bot-group-artifacts'
import { useGroupArtifactHistory } from './use-bot-group-artifacts'
import { openGroupArtifactSource } from './bot-group-artifact-source'
import type { BotGroupSession } from './BotGroupSessionReader'

type Props = {
  transcript: BotGroupTranscript
  roomId: string
  messages: readonly BotGroupMessage[]
  sessions: ReadonlyMap<string, BotGroupSession>
  fileContexts: ReadonlyMap<string, { fileLinkContext: NativeChatFileLinkContext }>
  reveal: (messageId: string) => void
}

const icon = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  document: FileText,
  other: File
}
const dateOptions: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}
const LIST_STEP = 50

function ArtifactFilter({
  value,
  options,
  onChange
}: {
  value: string
  options: Map<string, string>
  onChange: (key: string) => void
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="xs" className="w-full min-w-0" aria-label={options.get('all')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="max-w-xs">
        {[...options].map(([id, label]) => (
          <SelectItem key={id} value={id}>
            <span className="truncate">{label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ArtifactRow({
  file,
  room,
  context,
  previewFile,
  close,
  reveal
}: {
  file: GroupArtifact
  room?: string
  context: NativeChatFileLinkContext | null
  previewFile: ReturnType<typeof useGroupArtifactHistory>['previewFile']
  close: () => void
  reveal: () => void
}) {
  const t = useTranslate()
  const Icon = icon[file.kind]
  const opener = useNativeChatExplicitFileOpener(context)
  const name = basename(file.path)
  const jump = t('bots.groups.artifacts.source', 'Show in chat')
  const preview = t('components.native-chat.textAttachmentPreview.openInEditor', 'Open in editor')
  return (
    <li className="flex items-center gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-inset"
            className="h-auto min-w-0 flex-1 justify-start"
            aria-label={`${opener ? preview : jump} · ${name} · ${file.botName}`}
            onClick={() => {
              if (opener) {
                void previewFile(() => {
                  close()
                  opener.open(file.href, { destination: 'editor' })
                }, reveal)
              } else {
                reveal()
              }
            }}
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground">
              <Icon className="size-5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col items-stretch text-left">
              <span className="truncate font-medium" dir="auto">
                {name}
              </span>
              <span className="flex items-baseline gap-1.5 text-xs font-normal text-muted-foreground">
                <span className="truncate">
                  {file.botName}
                  {room ? ` · ${room}` : ''}
                </span>
                <span className="shrink-0">
                  · {uiDateTimeFormat(dateOptions).format(file.time)}
                </span>
              </span>
            </span>
            {!opener && <span className="text-xs text-muted-foreground">{jump}</span>}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4} className="max-w-sm break-all">
          {file.path}
        </TooltipContent>
      </Tooltip>
      {opener && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted-inset"
              size="icon-sm"
              aria-label={`${jump} · ${name}`}
              onClick={reveal}
            >
              <MessageSquare />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {jump}
          </TooltipContent>
        </Tooltip>
      )}
    </li>
  )
}

type ListProps = Props & { open: boolean; close: () => void }
const allFiles = { bot: 'all', kind: 'all', range: 'all' }

function ArtifactList(props: ListProps) {
  const [filters, setFilters] = useState(allFiles)
  // The sheet keeps its filters, but a membership change invalidates history and pending previews.
  return (
    <ArtifactResults
      key={props.transcript.group.revision}
      {...props}
      filters={filters}
      setFilters={setFilters}
    />
  )
}

function ArtifactResults({
  transcript,
  roomId,
  messages,
  sessions,
  fileContexts,
  reveal,
  open,
  close,
  filters,
  setFilters
}: ListProps & { filters: typeof allFiles; setFilters: (next: typeof allFiles) => void }) {
  const t = useTranslate()
  const { bot, kind, range } = filters
  const [limit, setLimit] = useState(LIST_STEP)
  const now = useNow(60_000)
  const { group } = transcript
  const before = transcript.hasEarlier ? transcript.messages[0]?.sequence : undefined
  const history = useGroupArtifactHistory(group, roomId, open, before)
  const current = useMemo(
    () => groupRoomArtifacts(group.id, roomId, messages, sessions),
    [group.id, roomId, messages, sessions]
  )
  const files = useMemo(() => {
    const seen = new Set<string>()
    return current
      .concat(history.files)
      .sort((a, b) => b.time - a.time)
      .flatMap((file) => {
        const context = fileContexts.get(file.botId)?.fileLinkContext ?? null
        const target = resolveNativeChatFileLink(file.href, context)
        const path = normalizeRuntimePathForComparison(target?.absolutePath ?? file.path)
        const key = JSON.stringify([file.roomId, file.botId, path])
        if (seen.has(key) || target?.isDirectoryHint) {
          return []
        }
        seen.add(key)
        return [{ key, file, context: target && file.canPreview ? context : null }]
      })
  }, [current, history.files, fileContexts])
  const bots = new Map([['all', t('bots.groups.allBots', 'All bots')]])
  for (const { file } of files) {
    if (!bots.has(file.botId)) {
      bots.set(file.botId, file.botName)
    }
  }
  const kinds = new Map([
    ['all', t('bots.groups.artifacts.allTypes', 'All types')],
    ['document', t('bots.groups.artifacts.documents', 'Documents')],
    ['image', t('bots.groups.artifacts.images', 'Images')],
    ['video', t('bots.groups.artifacts.videos', 'Videos')],
    ['audio', t('bots.groups.artifacts.audio', 'Audio')],
    ['other', t('bots.groups.artifacts.other', 'Other')]
  ])
  const times = new Map([
    ['all', t('auto.components.artifacts.ArtifactListFilterMenu.any', 'Any time')],
    ['today', t('auto.components.artifacts.ArtifactListFilterMenu.today', 'Today')],
    ['7', t('auto.components.artifacts.ArtifactListFilterMenu.pastWeek', 'Past 7 days')],
    ['30', t('auto.components.artifacts.ArtifactListFilterMenu.pastMonth', 'Past 30 days')]
  ])
  const since =
    range === 'all'
      ? 0
      : range === 'today'
        ? new Date(now).setHours(0, 0, 0, 0)
        : now - Number(range) * 86_400_000
  const person = bots.has(bot) ? bot : 'all'
  const filtered = files.filter(
    ({ file }) =>
      (person === 'all' || file.botId === person) &&
      (kind === 'all' || file.kind === kind) &&
      file.time >= since
  )
  const more = filtered.length > limit
  return (
    <>
      <SheetHeader className="mr-8">
        <SheetTitle>{t('auto.components.artifacts.ArtifactsPage.title', 'Artifacts')}</SheetTitle>
        <SheetDescription>
          <span className="block truncate">
            {t('bots.groups.artifacts.about', 'Files shared by bots in {{group}}', {
              group: group.name
            })}
          </span>
        </SheetDescription>
      </SheetHeader>
      <div className="grid grid-cols-3 gap-2 border-b border-border px-4 pb-4">
        <ArtifactFilter
          value={person}
          onChange={(bot) => setFilters({ ...filters, bot })}
          options={bots}
        />
        <ArtifactFilter
          value={kind}
          onChange={(kind) => setFilters({ ...filters, kind })}
          options={kinds}
        />
        <ArtifactFilter
          value={range}
          onChange={(range) => setFilters({ ...filters, range })}
          options={times}
        />
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <ul className="divide-y divide-border">
          {filtered.slice(0, limit).map(({ key, file, context }) => (
            <ArtifactRow
              key={key}
              file={file}
              context={context}
              previewFile={history.previewFile}
              room={
                group.threads?.length
                  ? botGroupRoomLabel(group, file.roomId === group.id ? undefined : file.roomId)
                  : undefined
              }
              close={close}
              reveal={() => {
                close()
                if (file.roomId === roomId) {
                  reveal(file.messageId)
                } else {
                  void openGroupArtifactSource(group, file)
                }
              }}
            />
          ))}
        </ul>
        {!filtered.length && !history.loading && !history.error ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground">
            <Files className="size-5" />
            {files.length ? (
              <>
                {t('components.native-chat.composer.noFiles', 'No matching files')}
                <Button size="xs" variant="outline" onClick={() => setFilters(allFiles)}>
                  {t(
                    'auto.components.artifacts.ArtifactListFilterMenu.clearFilters',
                    'Clear filters'
                  )}
                </Button>
              </>
            ) : (
              t('bots.groups.artifacts.empty', 'No files in these replies')
            )}
          </div>
        ) : null}
        {history.error && (
          <p role="alert" className="px-2 py-1 text-sm text-destructive">
            {history.error}
          </p>
        )}
        {(more || history.hasMore) && (
          <Button
            variant="ghost-inset"
            size="sm"
            className="mt-2 w-full"
            disabled={!more && history.loading}
            onClick={() => (more ? setLimit(limit + LIST_STEP) : history.loadMore())}
          >
            {more
              ? t('auto.components.artifacts.ArtifactCollection.loadMore', 'Load more')
              : history.loading
                ? t('common.loading', 'Loading…')
                : history.error
                  ? t('common.retry', 'Retry')
                  : t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
          </Button>
        )}
      </div>
    </>
  )
}

export function BotGroupArtifacts(props: Props) {
  const [open, setOpen] = useState(false)
  const t = useTranslate()
  const label = t('auto.components.artifacts.ArtifactsPage.title', 'Artifacts')
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            className="absolute right-2 top-1/2 -translate-y-1/2"
            size="icon-sm"
            variant="ghost-muted"
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Files />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="w-full sm:max-w-md">
          <ArtifactList {...props} open={open} close={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  )
}
