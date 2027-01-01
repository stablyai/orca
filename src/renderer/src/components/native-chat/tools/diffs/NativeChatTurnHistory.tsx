import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { createContext, useCallback, useMemo, useState, type ReactNode } from 'react'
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
import { useTranslate } from '@/i18n/use-translate'
import { getRelativePathInsideRoot } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { createNativeChatFileHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '#shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatTurnRows } from '@/components/native-chat/conversation/slots/use-native-chat-turn-membership'
import {
  NativeChatLinkClickContext,
  useNativeChatFileOpen
} from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { DiffLineCounts } from '@/components/right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { recordedFiles, recordedTurns, type HistoryTurn } from './native-chat-turn-history'

export const OpenTurnHistory = createContext<((key: string) => void) | null>(null)

type HistorySelection = {
  transcriptKey: string
  selected: string
  compared: string | null
  filePath: string | null
}

type HistoryProps = {
  rows: NativeChatTurnRows
  diffs: ReadonlyMap<string, NativeChatTurnDiff>
  unsettled: string | undefined
  earlier?: () => void
  loading: boolean
  failed: boolean
}

// Own the sheet outside the virtual rows so paging cannot unmount it.
export function NativeChatTurnHistoryScope({
  children,
  transcriptKey,
  visible,
  rows,
  ...props
}: Omit<HistoryProps, 'rows'> & {
  children: ReactNode
  transcriptKey: string
  visible: boolean
  rows: NativeChatTurnRows | null
}) {
  const [opened, setOpened] = useState<HistorySelection | null>(null)
  const open = useCallback(
    (key: string) => setOpened({ transcriptKey, selected: key, compared: null, filePath: null }),
    [transcriptKey]
  )
  return (
    <OpenTurnHistory.Provider value={open}>
      {children}
      {opened?.transcriptKey === transcriptKey && visible && rows && (
        <Sheet
          open
          onOpenChange={(value) => {
            if (!value) {
              setOpened(null)
            }
          }}
        >
          <SheetContent className="w-full sm:max-w-5xl">
            <TurnHistory {...props} rows={rows} selection={opened} onChange={setOpened} />
          </SheetContent>
        </Sheet>
      )}
    </OpenTurnHistory.Provider>
  )
}

function TurnHistory({
  rows,
  diffs,
  unsettled,
  earlier,
  loading,
  failed,
  selection,
  onChange
}: HistoryProps & {
  selection: HistorySelection
  onChange: (selection: HistorySelection) => void
}) {
  const t = useTranslate()
  const opener = useNativeChatFileOpen()
  const { selected, compared, filePath } = selection
  const messages = rows.structureMessages ?? rows.messages
  const { turnKeys } = rows
  const turns = useMemo(
    () => recordedTurns({ messages, turnKeys }, diffs, unsettled),
    [messages, turnKeys, diffs, unsettled]
  )
  const first = turns.find((turn) => turn.key === selected)
  const second = turns.find((turn) => turn.key === compared)
  const files = useMemo(
    () =>
      recordedFiles(
        first,
        second,
        (path) => opener?.resolvePath(createNativeChatFileHref(path, 'literal')) ?? path
      ),
    [first, second, opener]
  )
  const active = files.find((file) => file.path === filePath) ?? files[0]
  const displayPath = (path: string) =>
    getRelativePathInsideRoot(path, opener?.worktreePath ?? null) || path
  const latest = turns.at(-1)
  const dateTime = uiDateTimeFormat({ dateStyle: 'short', timeStyle: 'short' })
  function turnLabel(turn: HistoryTurn, index: number) {
    const number = t('nativeChat.turnHistory.position', 'Edit turn {{number}}', {
      number: index + 1
    })
    const count = t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
      count: turn.diff.files.length,
      defaultValue_one: '{{count}} changed file'
    })
    return [
      number,
      turn.timestamp > 0 && Number.isFinite(turn.timestamp) ? dateTime.format(turn.timestamp) : '',
      count,
      turn.prompt.slice(0, 160)
    ]
      .filter(Boolean)
      .join(' · ')
  }

  function picker(secondary: boolean) {
    const label = secondary
      ? t('nativeChat.turnHistory.compare', 'Compare with')
      : t('nativeChat.turnHistory.prompt', 'Prompt')
    const choice = secondary ? second : first
    return (
      <div className="min-w-0 space-y-1">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Select
          value={choice ? `turn:${choice.key}` : secondary ? 'none' : ''}
          onValueChange={(value) => {
            const key = value.slice('turn:'.length)
            if (secondary) {
              onChange({ ...selection, compared: value === 'none' ? null : key })
            } else {
              onChange({
                ...selection,
                selected: key,
                compared: key === compared ? null : compared,
                filePath: null
              })
            }
          }}
        >
          <SelectTrigger aria-label={label} size="sm" className="w-full min-w-0">
            <SelectValue placeholder={t('nativeChat.turnHistory.select', 'Choose a prompt')} />
          </SelectTrigger>
          <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
            {secondary && (
              <SelectItem value="none">
                {t('nativeChat.turnHistory.none', 'No comparison')}
              </SelectItem>
            )}
            {turns.map((turn, index) =>
              secondary && turn === first ? null : (
                <SelectItem key={turn.key} value={`turn:${turn.key}`} className="min-w-0">
                  <span className="line-clamp-2 min-w-0 break-words">{turnLabel(turn, index)}</span>
                </SelectItem>
              )
            )}
          </SelectContent>
        </Select>
      </div>
    )
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle>{t('nativeChat.turnHistory.title', 'Turn history')}</SheetTitle>
        <SheetDescription>
          {t(
            'nativeChat.turnHistory.help',
            'Recorded edits only. Shell changes may be missing, and concurrent edits cannot always be separated.'
          )}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-3 border-b border-border px-4 pb-4">
        {latest && latest !== first && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              onChange({ ...selection, selected: latest.key, compared: null, filePath: null })
            }}
          >
            {t('nativeChat.turnHistory.latest', 'Latest edit turn')}
          </Button>
        )}
        {earlier && (
          <Button size="xs" variant="outline" disabled={loading} onClick={earlier}>
            {loading
              ? t('components.native-chat.loadingEarlierMessages', 'Loading earlier messages…')
              : failed
                ? t('nativeChat.turnHistory.retry', 'Could not load earlier turns. Retry')
                : t('nativeChat.turnHistory.earlier', 'Load earlier turns')}
          </Button>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {picker(false)}
          {picker(true)}
        </div>
        {first && active && (
          <div className="flex min-w-0 items-center gap-3">
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
                count: files.length,
                defaultValue_one: '{{count}} changed file'
              })}
            </span>
            <Select
              value={active.path}
              onValueChange={(path) => onChange({ ...selection, filePath: path })}
            >
              <SelectTrigger
                size="sm"
                className="min-w-0 flex-1"
                aria-label={t('nativeChat.turnHistory.path', 'Changed file')}
                title={active.path}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
                {files.map((file) => (
                  <SelectItem key={file.path} value={file.path}>
                    <span className="min-w-0 truncate font-mono">{displayPath(file.path)}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      {first && active && (!compared || second) ? (
        <NativeChatLinkClickContext.Provider value={undefined}>
          <div
            key={JSON.stringify([selected, compared, active.path])}
            className={cn(
              'grid min-h-0 auto-rows-min gap-4 overflow-auto p-4 scrollbar-sleek',
              second && 'md:grid-cols-2'
            )}
          >
            <Patches turn={first} file={active.first} />
            {second && <Patches turn={second} file={active.second} />}
          </div>
        </NativeChatLinkClickContext.Provider>
      ) : (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t(
            'nativeChat.turnHistory.missing',
            'This turn is outside the loaded history. Load earlier turns or choose another prompt.'
          )}
        </p>
      )}
    </>
  )
}

function Patches({ turn, file }: { turn: HistoryTurn; file?: NativeChatTurnDiffFile }) {
  const t = useTranslate()
  const [shown, show] = useState(3)
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex items-start justify-between gap-2 text-sm font-medium">
        <p className="line-clamp-4 min-w-0 break-words">
          {turn.prompt || t('nativeChat.turnHistory.noPrompt', 'Prompt unavailable')}
        </p>
        <DiffLineCounts added={turn.diff.added} removed={turn.diff.removed} size="sm" />
      </div>
      {turn.diff.truncated && (
        <p className="text-xs text-muted-foreground">
          {t('components.native-chat.turnDiff.partial', 'Partial diff')}
        </p>
      )}
      {!file && (
        <p className="text-sm text-muted-foreground">
          {t('nativeChat.turnHistory.unchanged', 'No recorded edits to this path in this turn.')}
        </p>
      )}
      {file?.edits.slice(0, shown).map((edit) => {
        const patch = nativeChatTurnDiffEditFile(edit)
        return (
          <div key={`${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}>
            {patch && <NativeChatDiffCard file={patch} initialOpen />}
            {!patch?.lines.length && (
              <span className="text-xs text-muted-foreground">
                {t('nativeChat.turnHistory.noLines', 'No patch lines recorded for this edit.')}
              </span>
            )}
          </div>
        )
      })}
      {file && file.edits.length > shown && (
        <Button variant="outline" size="sm" onClick={() => show((n) => n + 3)}>
          {t('nativeChat.turnHistory.more', 'Show more edits')}
        </Button>
      )}
    </section>
  )
}
