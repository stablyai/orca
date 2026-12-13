import { ChevronRight } from 'lucide-react'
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
import {
  nativeChatTurnDiffEditFile,
  NATIVE_CHAT_TURN_DIFF_FILE_LIMIT,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

function TurnDiffFilePatches({ file }: { file: NativeChatTurnDiffFile }): React.JSX.Element {
  return (
    <div className="pl-2">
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

function TurnDiffFileRow({ file }: { file: NativeChatTurnDiffFile }): React.JSX.Element {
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
      <div className="flex min-w-0 items-center gap-0.5">
        <NativeChatFileCard
          variant="row"
          path={file.path}
          name={name}
          detail={shownPath.slice(0, -name.length)}
          meta={
            <>
              <DiffLineCounts added={file.added} removed={file.removed} />
              <span>
                {'· '}
                {file.deleted
                  ? t('components.native-chat.turnDiff.deleted', 'Deleted')
                  : nativeChatFileType(file.path)}
              </span>
            </>
          }
          action={openAction}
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
  const turnKey = diff.files[0]?.edits[0]?.target.messageId
  const { open, setOpen } = useNativeChatDisclosure(`turn-diff-open:${turnKey}`, true)
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${turnKey}`,
    false
  )
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_FILE_LIMIT
  )
  return (
    <div
      className={`${NATIVE_CHAT_HIDEABLE_CARD_CLASS} rounded-lg border border-chat-code-border p-2 text-xs text-chat-foreground-faint`}
    >
      <div className="flex min-w-0 items-center gap-1.5 px-1">
        <button
          type="button"
          className="flex min-w-0 items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="min-w-0 truncate">
            {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
              count: diff.files.length,
              defaultValue_one: '{{count}} changed file'
            })}
          </span>
          <DiffLineCounts added={diff.added} removed={diff.removed} />
          {diff.truncated ? (
            <span>{t('components.native-chat.turnDiff.partial', 'Partial diff')}</span>
          ) : null}
          <ChevronRight
            aria-hidden
            className={open ? 'size-3.5 shrink-0 rotate-90' : 'size-3.5 shrink-0'}
          />
        </button>
        <NativeChatCardHideButton
          updates={{ nativeChatTurnDiffSummary: false }}
          settingSectionId={NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID}
          hiddenMessage={t(
            'components.native-chat.turnDiff.hidden',
            "Orca won't show turn diffs anymore"
          )}
        />
      </div>
      <NativeChatExpandable open={open}>
        <div className="space-y-0.5 pt-1">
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
      </NativeChatExpandable>
    </div>
  )
}
