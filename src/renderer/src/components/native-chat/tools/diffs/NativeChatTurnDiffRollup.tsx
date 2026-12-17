import { formatBytesOneDecimal } from '../../../../../../shared/text/format-bytes'
import {
  getRevealInFileManagerLabel,
  revealInFileManager,
  getWorkspaceFileRevealOwner
} from '@/lib/files/os-open/reveal-in-file-manager'
import { useAppStore } from '@/store/index'
import { ChevronRight, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { warmNativeChatDiffCard } from './native-chat-diff-card-body-preload'
import { NativeChatFileCard, nativeChatFileType } from '../../files/NativeChatFileCard'
import { useNativeChatChangedFileOpen } from '../../files/use-native-chat-changed-file-open'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { getRelativePathInsideRoot } from '@/lib/path'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import {
  NativeChatCardHideButton,
  NATIVE_CHAT_HIDEABLE_CARD_CLASS
} from '../../messages/disclosure/NativeChatCardHideButton'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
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
  file: NativeChatTurnDiff['files'][number]
  hideButton?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const name = nativeChatEditFileBaseName(file.path)
  const disclosureKey = `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`
  const { open, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  // Deleted by this turn: nothing to open, though the chevron still shows what it removed.
  const openAction = useNativeChatChangedFileOpen(file.path, !file.deleted)
  const opener = useNativeChatFileOpen()
  const worktreePath = opener?.worktreePath ?? null
  // Agents often name files absolutely; the chat's own directory is noise in a narrow row.
  const shownPath = getRelativePathInsideRoot(file.path, worktreePath) ?? file.path
  if (file.contentKind === 'bytes') {
    const label = getRevealInFileManagerLabel(t)
    return (
      <div className="flex min-w-0 items-center gap-0.5">
        <NativeChatFileCard
          variant="row"
          path={file.path}
          name={name}
          detail={shownPath.slice(0, -name.length)}
          meta={
            <span>
              {nativeChatFileType(file.path)}
              {' \u00b7 '}
              {formatBytesOneDecimal(file.size)}
            </span>
          }
          action={openAction}
        />
        {hideButton}
        {opener && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            title={label}
            aria-label={label}
            onClick={() =>
              void revealInFileManager(
                file.path,
                getWorkspaceFileRevealOwner(useAppStore.getState(), opener.worktreeId, {})
              )
            }
          >
            <FolderOpen aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>
    )
  }
  return (
    <div>
      <div className="flex min-w-0 items-center gap-0.5">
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
              <DiffLineCounts added={file.added} removed={file.removed} />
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
          <ChevronRight aria-hidden className={open ? 'size-3.5 rotate-90' : 'size-3.5'} />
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
    `turn-diff-files:${diff.files[0]?.target?.messageId ?? diff.files[0]?.path}`,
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
      className={`${NATIVE_CHAT_HIDEABLE_CARD_CLASS} rounded-lg border border-chat-code-border text-xs text-chat-foreground-faint ${single ? 'p-1' : 'p-2'}`}
    >
      {single ? null : (
        <div className="flex min-w-0 items-center gap-1.5 px-1.5 pb-1">
          <span className="flex min-w-0 items-baseline gap-1.5 overflow-x-clip">
            <span className="min-w-0 truncate">
              {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
                count: diff.files.length,
                defaultValue_one: '{{count}} changed file'
              })}
            </span>
            {diff.files.some((file) => file.contentKind !== 'bytes') && (
              <DiffLineCounts added={diff.added} removed={diff.removed} />
            )}
            {diff.truncated ? (
              <span>{t('components.native-chat.turnDiff.partial', 'Partial diff')}</span>
            ) : null}
          </span>
          {hideButton}
        </div>
      )}
      <div className="space-y-0.5">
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
