import { Fragment, useState } from 'react'
import { FolderPlus, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { joinPath } from '@/lib/path'
import { appStoreActions } from '@/store/actions'
import {
  perforceSectionOrder,
  type PerforcePanelSection
} from '../../../../../shared/perforce/perforce-settings'
import type { PerforceEntry } from '../../../../../shared/perforce/perforce-types'
import { PerforceChangelistHeader } from './perforce-changelist-section'
import { NewChangelistDialog, UnshelveDialog } from './perforce-dialogs'
import { PerforceFileActions } from './perforce-file-actions'
import { PerforceFileContextMenu } from './perforce-file-context-menu'
import { PerforceFileRow } from './perforce-file-row'
import { PerforceOutsideFileRow } from './perforce-outside-file-row'
import { PerforceUnopenedNote } from './perforce-unopened-note'
import { PerforcePanelHeader } from './perforce-panel-header'
import { rowKey, usePerforceGroups } from './use-perforce-groups'
import { usePerforceSelection } from './use-perforce-selection'
import { usePerforceDescriptionTemplate } from './use-perforce-description-template'
import { SectionHeader } from './perforce-section-header'
import { usePerforceChangelistActions } from './use-perforce-changelist-actions'
import { usePerforceSettings } from './use-perforce-settings'
import { usePerforceStatus } from './use-perforce-status'
import { usePerforceDiffTabs } from './use-perforce-diff-tabs'
import { useTranslate } from '@/i18n/use-translate'
import { perforceActionMessages as actionMessages } from './perforce-action-messages'
import {
  perforceOperationsFor,
  type PerforceWorkspaceTarget
} from '../../../runtime/runtime-perforce-client'

export function PerforcePanel({
  worktreeId,
  target
}: {
  worktreeId: string
  target: PerforceWorkspaceTarget
}) {
  const t = useTranslate()
  const { worktreePath } = target
  const p4 = perforceOperationsFor(target, { wake: true })
  const settings = usePerforceSettings()
  const { status, error, busy, refresh, run } = usePerforceStatus(
    target,
    settings.refreshIntervalSeconds
  )
  const openFile = appStoreActions.openFile
  const [message, setMessage] = useState('')
  const [newChangelistPaths, setNewChangelistPaths] = useState<string[] | null>(null)
  const [unshelveOpen, setUnshelveOpen] = useState(false)
  const [collapsedChangelists, setCollapsedChangelists] = useState<ReadonlySet<number>>(new Set())
  const { selected, select, focusForContextMenu } = usePerforceSelection()
  const template = usePerforceDescriptionTemplate(settings, status, setMessage)
  // Why: the box stays editable while an operation runs, so text typed meanwhile must survive it.
  const replaceMessageIfUnchanged = (sent: string, next: string): void =>
    setMessage((current) => (current === sent ? next : current))

  const { groups, orderedKeys } = usePerforceGroups(
    status,
    settings.groupOrder,
    collapsedChangelists
  )

  const { openEntryDiff, openShelvedFile } = usePerforceDiffTabs(worktreeId, worktreePath)
  const paths = (entries: PerforceEntry[]): string[] => entries.map((entry) => entry.path)
  const { ask, generateDescription, shelveChanges, buildActions, unshelve, unshelveIntoNew } =
    usePerforceChangelistActions({ target, run, busy, settings, openShelvedFile })

  const submitDefault = async (): Promise<void> => {
    const ok = await run(
      () =>
        p4('submit', {
          changelist: 'default',
          message
        }),
      actionMessages.submittedChange()
    )
    if (ok) {
      replaceMessageIfUnchanged(message, template)
    }
  }

  const confirmDiscard = async (entries: PerforceEntry[]): Promise<void> => {
    if (
      await ask(
        actionMessages.revertEntriesConfirm(paths(entries)),
        settings.confirmDestructiveActions,
        t('perforce.ui.revertChanges', 'Revert changes'),
        true
      )
    ) {
      void run(() => p4('discard', { entries }))
    }
  }

  const openedTargets = (clicked: PerforceEntry): PerforceEntry[] => {
    // Why the rendered keys: a collapsed changelist's selected files are hidden and must not ride along.
    const shown = new Set(orderedKeys.filter((key) => selected.has(key)))
    const picked = (status?.entries ?? []).filter(
      (entry) => entry.group === 'opened' && shown.has(rowKey(entry))
    )
    return picked.some((entry) => entry.path === clicked.path) ? picked : [clicked]
  }

  const renderRows = (entries: PerforceEntry[]) =>
    entries.map((entry) => {
      const row = (
        <PerforceFileRow
          key={rowKey(entry)}
          entry={entry}
          fullPath={joinPath(worktreePath, entry.path)}
          selected={selected.has(rowKey(entry))}
          onSelect={(event) => {
            if (select(rowKey(entry), event, orderedKeys) === 'plain') {
              openEntryDiff(entry)
            }
          }}
          onContextMenu={() => focusForContextMenu(rowKey(entry))}
          actions={
            <PerforceFileActions
              entry={entry}
              busy={busy}
              onOpen={() =>
                void run(() =>
                  p4('open', {
                    filePaths: [entry.path]
                  })
                )
              }
              onDiscard={() => void confirmDiscard([entry])}
            />
          }
        />
      )
      if (entry.group !== 'opened') {
        return row
      }
      const targets = openedTargets(entry)
      return (
        <PerforceFileContextMenu
          key={rowKey(entry)}
          targets={targets}
          changelists={status?.changelists ?? []}
          onOpen={() =>
            openFile({
              filePath: joinPath(worktreePath, entry.path),
              relativePath: entry.path,
              worktreeId,
              language: detectLanguage(entry.path),
              mode: 'edit'
            })
          }
          onMoveToChangelist={(changelist) =>
            void run(() =>
              p4('moveToChangelist', {
                filePaths: paths(targets),
                changelist
              })
            )
          }
          onMoveToNewChangelist={() => setNewChangelistPaths(paths(targets))}
          onRevert={() => void confirmDiscard(targets)}
          onShelveChanges={() => shelveChanges(targets)}
        >
          {row}
        </PerforceFileContextMenu>
      )
    })

  if (!status) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
        {error ?? t('perforce.ui.loadingPerforceWorkspace', 'Loading Perforce workspace…')}
      </div>
    )
  }

  const { info } = status
  const defaultCount = groups.defaultList.length + groups.defaultOutside.length
  const nothingPending =
    defaultCount + groups.modified.length + groups.fresh.length === 0 &&
    groups.numbered.length === 0 &&
    !status.unopenedPending &&
    !status.unopenedFailed
  const canSubmit = message.trim().length > 0 && defaultCount > 0
  const createFilePaths = (files: PerforceEntry[]): string[] =>
    settings.newChangelistMode === 'empty' ? [] : paths(files)

  const sections: Record<PerforcePanelSection, React.ReactNode> = {
    default:
      defaultCount > 0 ? (
        <>
          <SectionHeader
            title={t('perforce.ui.defaultChangelist', 'Default changelist')}
            count={defaultCount}
          >
            <Button
              variant="ghost"
              size="icon-xs"
              title={
                settings.newChangelistMode === 'empty'
                  ? t(
                      'perforce.ui.createAnEmptyChangelistUsesThe',
                      'Create an empty changelist (uses the description above)'
                    )
                  : t(
                      'perforce.ui.moveToANewChangelistUses',
                      'Move to a new changelist (uses the description above)'
                    )
              }
              disabled={busy || message.trim().length === 0}
              onClick={() =>
                void run(
                  () =>
                    p4('createChangelist', {
                      description: message,
                      filePaths: createFilePaths(groups.defaultList)
                    }),
                  actionMessages.createdChangelist()
                ).then((ok) => ok && replaceMessageIfUnchanged(message, template))
              }
            >
              <FolderPlus />
            </Button>
          </SectionHeader>
          {renderRows(groups.defaultList)}
          {groups.defaultOutside.map((file) => (
            <PerforceOutsideFileRow key={file.depotPath} file={file} />
          ))}
        </>
      ) : null,
    numbered: (
      <>
        {groups.numbered.map(({ changelist, files, outside }) => (
          <div key={changelist.id}>
            <PerforceChangelistHeader
              changelist={changelist}
              fileCount={files.length + outside.length}
              collapsed={collapsedChangelists.has(changelist.id)}
              aiEnabled={settings.aiDescriptionEnabled}
              onToggle={() =>
                setCollapsedChangelists((prev) => {
                  const next = new Set(prev)
                  if (!next.delete(changelist.id)) {
                    next.add(changelist.id)
                  }
                  return next
                })
              }
              actions={buildActions(changelist, files, outside.length)}
            />
            {collapsedChangelists.has(changelist.id) ? null : (
              <>
                {renderRows(files)}
                {outside.map((file) => (
                  <PerforceOutsideFileRow key={file.depotPath} file={file} />
                ))}
              </>
            )}
          </div>
        ))}
      </>
    ),
    modified:
      groups.modified.length > 0 ? (
        <>
          <SectionHeader
            title={t('perforce.ui.modifiedNotOpened', 'Modified, not opened')}
            count={groups.modified.length}
          >
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  p4('open', {
                    filePaths: paths(groups.modified)
                  })
                )
              }
            >
              {t('perforce.ui.openAll', 'Open all')}
            </Button>
          </SectionHeader>
          {renderRows(groups.modified)}
        </>
      ) : null,
    new:
      groups.fresh.length > 0 ? (
        <>
          <SectionHeader title={t('perforce.ui.newFiles', 'New files')} count={groups.fresh.length}>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  p4('open', {
                    filePaths: paths(groups.fresh)
                  })
                )
              }
            >
              {t('perforce.ui.addAll', 'Add all')}
            </Button>
          </SectionHeader>
          {renderRows(groups.fresh)}
        </>
      ) : null
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PerforcePanelHeader
        info={info}
        busy={busy}
        onRefresh={() => void refresh()}
        onSync={() => void run(() => p4('sync', {}), actionMessages.workspaceSynced())}
        onUnshelve={() => setUnshelveOpen(true)}
      />
      {error ? <div className="px-2 py-1 text-xs text-destructive">{error}</div> : null}
      <div className="flex flex-col gap-2 border-b border-border p-2">
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={t('perforce.ui.changelistDescription', 'Changelist description')}
          rows={3}
          className="min-h-0"
        />
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            className="flex-1"
            disabled={busy || !canSubmit}
            onClick={() => {
              void ask(
                actionMessages.submitDefaultConfirm(),
                settings.confirmSubmit,
                t('perforce.ui.submitChange', 'Submit change')
              ).then((confirmed) => (confirmed ? submitDefault() : undefined))
            }}
          >
            {t('perforce.ui.submitChange2', 'Submit Change')}
          </Button>
          {settings.aiDescriptionEnabled ? (
            <Button
              size="icon-sm"
              variant="outline"
              title={t('perforce.ui.generateDescriptionWithAi', 'Generate description with AI')}
              disabled={busy || groups.defaultList.length === 0}
              onClick={() =>
                void generateDescription('default', paths(groups.defaultList)).then(
                  (text) => text && replaceMessageIfUnchanged(message, text)
                )
              }
            >
              <Sparkles />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2 scrollbar-sleek">
        {nothingPending ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            {t('perforce.ui.noPendingChanges', 'No pending changes')}
          </div>
        ) : null}
        {perforceSectionOrder(settings.groupOrder).map((id) => (
          <Fragment key={id}>{sections[id]}</Fragment>
        ))}
        <PerforceUnopenedNote status={status} />
      </div>
      {newChangelistPaths ? (
        <NewChangelistDialog
          fileCount={settings.newChangelistMode === 'empty' ? 0 : newChangelistPaths.length}
          initialDescription={template}
          onGenerate={
            settings.aiDescriptionEnabled
              ? () => generateDescription('new', newChangelistPaths)
              : undefined
          }
          onCancel={() => setNewChangelistPaths(null)}
          onCreate={(description) =>
            run(
              () =>
                p4('createChangelist', {
                  description,
                  filePaths: settings.newChangelistMode === 'empty' ? [] : newChangelistPaths
                }),
              actionMessages.createdChangelist()
            )
          }
        />
      ) : null}
      {unshelveOpen ? (
        <UnshelveDialog
          changelists={status.changelists}
          onCancel={() => setUnshelveOpen(false)}
          onUnshelve={unshelve}
          onUnshelveIntoNew={unshelveIntoNew}
        />
      ) : null}
    </div>
  )
}
