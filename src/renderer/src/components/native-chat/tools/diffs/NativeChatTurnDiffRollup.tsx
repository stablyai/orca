import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { warmNativeChatDiffCard } from './native-chat-diff-card-body-preload'
import { NativeChatFileCard } from '../../files/NativeChatFileCard'
import { useNativeChatChangedFileOpen } from '../../files/use-native-chat-changed-file-open'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { getRelativePathInsideRoot } from '@/lib/path'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import {
  NativeChatCardHideButton,
  NATIVE_CHAT_HIDEABLE_CARD_CLASS
} from '../../messages/disclosure/NativeChatCardHideButton'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { nativeChatTimelineChevronStateClass } from '../../messages/events/native-chat-timeline-row'
import { nativeChatEditFileBaseName } from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { NATIVE_CHAT_TURN_DIFF_SHOWN_FILES } from '../../viewport/virtualization/native-chat-row-height-estimate'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

function TurnDiffFilePatches({ file }: { file: NativeChatTurnDiffFile }): React.JSX.Element {
  return (
    <div className="pl-1.5">
      {file.edits.map((edit) => {
        const patch = nativeChatTurnDiffEditFile(edit)
        return patch ? (
          <NativeChatDiffCard
            key={`${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
            file={patch}
            initialOpen
            disclosureKey={`turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
          />
        ) : null
      })}
    </div>
  )
}

function TurnDiffFileRow({
  file,
  hideButton
}: {
  file: NativeChatTurnDiffFile
  hideButton?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const name = nativeChatEditFileBaseName(file.path)
  const disclosureKey = `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`
  const { open, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  // Deleted by this turn: nothing to open, though the chevron still shows what it removed.
  const openAction = useNativeChatChangedFileOpen(file.path, !file.deleted)
  const worktreePath = useNativeChatFileOpen()?.worktreePath ?? null
  // Agents often name files absolutely; the chat's own directory is noise in a narrow row.
  const shownPath = getRelativePathInsideRoot(file.path, worktreePath) ?? file.path
  return (
    <div>
      <div className="group/timeline-row flex min-w-0 items-center gap-0.5">
        <NativeChatFileCard
          variant="row"
          path={file.path}
          name={name}
          detail={shownPath.slice(0, -name.length)}
          meta={
            <>
              {file.deleted ? (
                <span>{t('components.native-chat.turnDiff.deleted', 'Deleted')}</span>
              ) : null}
              <DiffLineCounts added={file.added} removed={file.removed} size="sm" />
            </>
          }
          action={openAction}
        />
        {hideButton}
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0"
          aria-expanded={open}
          aria-label={t('components.native-chat.turnDiff.showDiff', 'Show diff: {{path}}', {
            path: file.path
          })}
          onClick={() => setOpen(!open)}
          // Its patches open with the row, before a card of theirs could load the grammar.
          onPointerEnter={() => warmNativeChatDiffCard(file.path)}
          onFocus={() => warmNativeChatDiffCard(file.path)}
        >
          <ChevronRight
            aria-hidden
            // Always shown: hidden, its slot reads as lopsided padding beside the counts.
            className={cn('size-3.5', nativeChatTimelineChevronStateClass(open, false))}
          />
        </Button>
      </div>
      <NativeChatExpandable open={open}>
        <TurnDiffFilePatches file={file} />
      </NativeChatExpandable>
    </div>
  )
}

function TurnDiffFileList({ diff }: { diff: NativeChatTurnDiff }): React.JSX.Element {
  const t = useTranslate()
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${diff.files[0]?.edits[0]?.target.messageId}`,
    false
  )
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  )
  return (
    <div className="space-y-1.5">
      {files.map((file) => (
        <TurnDiffFileRow key={file.path} file={file} />
      ))}
      {remaining > 0 ? (
        <Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
          {t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
            count: remaining
          })}
        </Button>
      ) : null}
    </div>
  )
}

export function NativeChatTurnDiffRollup({
  diff,
  turnKey
}: {
  diff: NativeChatTurnDiff
  turnKey?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { open, setOpen } = useNativeChatDisclosure(
    turnKey === undefined ? undefined : `turn-diff-open:${turnKey}`,
    true
  )
  const cardClassName = `${NATIVE_CHAT_HIDEABLE_CARD_CLASS} rounded-lg border border-chat-code-border text-xs text-chat-foreground-faint`
  const hideButton = (
    <NativeChatCardHideButton
      updates={{ nativeChatTurnDiffSummary: false }}
      settingSectionId={NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID}
      hiddenMessage={t(
        'components.native-chat.turnDiff.hidden',
        "Orca won't show turn diffs anymore"
      )}
    />
  )
  if (diff.files.length === 1 && !diff.truncated) {
    return (
      <div className={`${cardClassName} px-1 py-1.5`}>
        <TurnDiffFileRow file={diff.files[0]} hideButton={hideButton} />
      </div>
    )
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <div className={`${cardClassName} px-2 py-3`}>
        <div
          className={cn(
            'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-0.5',
            open && 'pb-2'
          )}
        >
          <CollapsibleTrigger asChild>
            <button
              type="button"
              data-native-chat-turn-diff-toggle
              className="group col-span-full row-start-1 grid h-6 min-w-0 cursor-pointer grid-cols-subgrid items-center rounded-md text-left hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="flex min-w-0 items-baseline gap-1.5 overflow-x-clip whitespace-nowrap px-1.5">
                <span className="min-w-0 truncate">
                  {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
                    count: diff.files.length,
                    defaultValue_one: '{{count}} changed file'
                  })}
                </span>
                <DiffLineCounts added={diff.added} removed={diff.removed} size="sm" />
                {diff.truncated ? (
                  <span className="max-w-1/2 shrink-0 truncate">
                    {t('components.native-chat.turnDiff.partial', 'Partial diff')}
                  </span>
                ) : null}
              </span>
              <span className="col-start-3 flex size-6 items-center justify-center">
                <ChevronRight
                  aria-hidden
                  className="size-3.5 text-chat-foreground-faint transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
                />
              </span>
            </button>
          </CollapsibleTrigger>
          <div className="relative col-start-2 row-start-1 flex">{hideButton}</div>
        </div>
        <CollapsibleContent>
          <TurnDiffFileList diff={diff} />
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}
