import { Fragment } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { nativeChatEditFilePatchText } from '#shared/native-chat/tools/native-chat-edit-cards'
import { NativeChatDiffPatch } from './NativeChatDiffPatch'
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
import {
  nativeChatTimelineChevronStateClass,
  nativeChatTimelineRevealClass
} from '../../messages/events/native-chat-timeline-row'
import {
  nativeChatEditFileBaseName,
  type NativeChatEditFile
} from '#shared/native-chat/tools/native-chat-edit-model'
import { NATIVE_CHAT_TURN_DIFF_SHOWN_FILES } from '../../viewport/virtualization/native-chat-row-height-estimate'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

function filePatches(file: NativeChatTurnDiffFile): { key: string; patch: NativeChatEditFile }[] {
  return file.edits.flatMap((edit) => {
    const patch = nativeChatTurnDiffEditFile(edit)
    return patch && (patch.lines.length > 0 || patch.oldPath)
      ? [{ patch, key: `${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}` }]
      : []
  })
}

/** What the lines below cannot say: the file's old name, and that the diff was cut. */
function TurnDiffPatchNote({ patch }: { patch: NativeChatEditFile }): React.JSX.Element | null {
  const t = useTranslate()
  const { oldPath, path, truncated } = patch
  if (!oldPath && !truncated) {
    return null
  }
  return (
    <div className="flex min-w-0 items-baseline gap-2 px-1.5">
      {oldPath ? (
        <span className="min-w-0 truncate" title={`${oldPath} → ${path}`}>
          <span className="sr-only">{oldPath}</span>
          <span aria-hidden className="line-through">
            {nativeChatEditFileBaseName(oldPath)}
          </span>
          {' → '}
          {nativeChatEditFileBaseName(path)}
        </span>
      ) : null}
      {truncated ? (
        <span className="shrink-0">
          {t('components.native-chat.tool.diffTruncated', 'Diff truncated')}
        </span>
      ) : null}
    </div>
  )
}

/** Mounted only while its row is open, so a closed file builds no lines. */
function TurnDiffFilePatches({ file }: { file: NativeChatTurnDiffFile }): React.JSX.Element {
  return (
    <div className="space-y-1 pb-1.5">
      {filePatches(file).map(({ patch, key }) => (
        <Fragment key={key}>
          <TurnDiffPatchNote patch={patch} />
          {patch.lines.length > 0 ? <NativeChatDiffPatch file={patch} flush /> : null}
        </Fragment>
      ))}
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
        <NativeChatCopyButton
          text={() =>
            filePatches(file)
              .map(({ patch }) => nativeChatEditFilePatchText(patch.lines))
              .filter(Boolean)
              .join('\n')
          }
          label={t('components.native-chat.tool.copyDiff', 'Copy diff')}
          // Its place stays, so nothing moves when it shows.
          className={cn('shrink-0', nativeChatTimelineRevealClass(false, true))}
        />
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

export function NativeChatTurnDiffRollup({
  diff
}: {
  diff: NativeChatTurnDiff
}): React.JSX.Element {
  const t = useTranslate()
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${diff.files[0]?.edits[0]?.target.messageId}`,
    false
  )
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  )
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
  // One whole file is its own summary: the row alone, one line tall, carries the Hide button.
  const single = diff.files.length === 1 && !diff.truncated
  return (
    <div
      className={`${NATIVE_CHAT_HIDEABLE_CARD_CLASS} rounded-lg border border-chat-code-border text-xs text-chat-foreground-faint ${single ? 'px-1 py-1.5' : 'px-2 py-3'}`}
    >
      {single ? null : (
        <div className="flex min-w-0 items-center gap-1.5 px-1.5 pb-2">
          <span className="flex min-w-0 items-baseline gap-1.5 overflow-x-clip">
            <span className="min-w-0 truncate">
              {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
                count: diff.files.length,
                defaultValue_one: '{{count}} changed file'
              })}
            </span>
            <DiffLineCounts added={diff.added} removed={diff.removed} size="sm" />
            {diff.truncated ? (
              <span>{t('components.native-chat.turnDiff.partial', 'Partial diff')}</span>
            ) : null}
          </span>
          {hideButton}
        </div>
      )}
      <div className="space-y-1.5">
        {files.map((file) => (
          <TurnDiffFileRow
            key={file.path}
            file={file}
            hideButton={single ? hideButton : undefined}
          />
        ))}
        {remaining > 0 ? (
          <Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
            {t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
              count: remaining
            })}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
