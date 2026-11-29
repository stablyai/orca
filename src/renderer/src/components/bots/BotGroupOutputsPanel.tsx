import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { ArrowUpRight, FileText, ImageIcon, MoreHorizontal, PackageOpen } from 'lucide-react'
import { useAppStore } from '@/store'
import { botRefKey } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { nativeChatLinkActions } from '../native-chat/links/actions/native-chat-link-target-actions'
import { useBotGroupForWorkspace } from './bot-workspace'
import {
  readBotGroupOutputRoom,
  subscribeBotGroupOutputRoom,
  type BotGroupOutputRoom
} from './bot-group-output-room'
import { collectBotGroupOutputs, type BotGroupOutput, type OutputKind } from './bot-group-outputs'

const DATE_OPTIONS: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }
const ALL = 'all'

export default function BotGroupOutputsPanel(): React.JSX.Element {
  const workspaceId = useAppStore((state) => state.activeWorktreeId)
  const group = useBotGroupForWorkspace(workspaceId)
  const key = group ? botRefKey(group) : null
  const read = useCallback(() => readBotGroupOutputRoom(key), [key])
  const room = useSyncExternalStore(subscribeBotGroupOutputRoom, read, read)
  const t = useTranslate()
  return room ? (
    <BotGroupOutputsList key={room.tabId} room={room} />
  ) : (
    <p className="p-4 text-sm text-muted-foreground">
      {t('bots.groups.outputs.openChat', 'Open a group chat to see its outputs.')}
    </p>
  )
}

export function BotGroupOutputsList({ room }: { room: BotGroupOutputRoom }): React.JSX.Element {
  const t = useTranslate()
  const rows = useSyncExternalStore(room.rows.subscribe, room.rows.read, room.rows.read)
  const outputs = useMemo(() => collectBotGroupOutputs(rows, room.turns), [rows, room.turns])
  const [kind, setKind] = useState(ALL)
  const [bot, setBot] = useState(ALL)
  const bots = useMemo(
    () => new Map(outputs.map((output) => [`bot:${output.botId}`, output.botName])),
    [outputs]
  )
  const selectedBot = bots.has(bot) ? bot : ALL
  const result = outputs.filter(
    (output) =>
      (kind === ALL || output.kind === kind) &&
      (selectedBot === ALL || `bot:${output.botId}` === selectedBot)
  )
  const types: Record<OutputKind, string> = {
    image: t('bots.groups.outputs.images', 'Images'),
    document: t('bots.groups.outputs.documents', 'Documents'),
    file: t('bots.groups.outputs.otherFiles', 'Other files')
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {outputs.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b px-3 py-2">
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger size="sm" aria-label={t('bots.groups.outputs.fileType', 'File type')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('bots.groups.outputs.allTypes', 'All types')}</SelectItem>
              {Object.entries(types).map(([value, name]) => (
                <SelectItem key={value} value={value}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={selectedBot} onValueChange={setBot}>
            <SelectTrigger
              size="sm"
              aria-label={t('bots.groups.outputs.bot', 'Bot')}
              className="max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('bots.groups.outputs.allBots', 'All bots')}</SelectItem>
              {[...bots].map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {result.length ? (
          <ul className="divide-y">
            {result.map((output) => (
              <BotGroupOutputRow key={output.id} output={output} room={room} />
            ))}
          </ul>
        ) : (
          <p className="px-1 py-2 text-sm text-muted-foreground">
            {outputs.length
              ? t('bots.groups.outputs.noMatches', 'No files match these filters.')
              : t('bots.groups.outputs.empty', 'No files shared by bots in this chat yet.')}
          </p>
        )}
        {room.loadEarlier && (
          <Button className="mt-2" variant="ghost" size="sm" onClick={room.loadEarlier}>
            {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
          </Button>
        )}
      </div>
    </div>
  )
}

function BotGroupOutputRow({
  output,
  room
}: {
  output: BotGroupOutput
  room: BotGroupOutputRoom
}): React.JSX.Element {
  const t = useTranslate()
  const context = room.fileContexts.get(output.botId)?.fileLinkContext ?? null
  const actions = nativeChatLinkActions(output.href, context, t)
  const Icon =
    output.kind === 'image' ? ImageIcon : output.kind === 'document' ? FileText : PackageOpen
  const date = new Date(output.timestamp)
  const source = t('bots.groups.outputs.source', 'Go to message')
  return (
    <li className="flex items-center gap-2 py-2">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          title={output.name}
          disabled={!actions}
          className="block max-w-full truncate rounded-sm text-left text-sm font-medium enabled:hover:underline focus-visible:outline-ring"
          onClick={() => actions?.primary.run()}
        >
          {output.name}
        </button>
        <p className="truncate text-xs text-muted-foreground">
          {output.botName}
          {' · '}
          <time dateTime={date.toISOString()}>{uiDateTimeFormat(DATE_OPTIONS).format(date)}</time>
        </p>
      </div>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={source}
        title={source}
        onClick={() => room.jumpToTurn(output.operationId)}
      >
        <ArrowUpRight aria-hidden />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!actions}
            aria-label={t('bots.groups.outputs.fileActions', 'File actions')}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions && (
            <DropdownMenuItem onSelect={() => actions.primary.run()}>
              {actions.primary.label}
            </DropdownMenuItem>
          )}
          {actions?.alternate && (
            <DropdownMenuItem onSelect={actions.alternate.run}>
              {actions.alternate.label}
            </DropdownMenuItem>
          )}
          {actions?.secondaryActions?.map((action) => (
            <DropdownMenuItem key={action.label} onSelect={action.run}>
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
