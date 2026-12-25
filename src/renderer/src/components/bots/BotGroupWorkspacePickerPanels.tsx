import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  distinctLabel,
  same,
  type distinguish,
  type Snapshot,
  type Target
} from './bot-group-workspace-options'

type ChoiceRow = ReturnType<typeof distinguish>[number]

export function WorkspaceReadOnlyPanel({
  group,
  members,
  snapshot,
  target,
  saving,
  hasPendingRead,
  pendingNotFound,
  seat,
  setSeat,
  file,
  setFile,
  sendRead,
  resendOriginalRead,
  discardPendingRead,
  change
}: {
  group: BotGroup
  members: readonly { id: string; name: string }[]
  snapshot: Snapshot
  target: Target
  saving: boolean
  hasPendingRead: boolean
  pendingNotFound: boolean
  seat: string
  setSeat: (v: string) => void
  file: string
  setFile: (v: string) => void
  sendRead: () => Promise<void>
  resendOriginalRead: () => Promise<void>
  discardPendingRead: () => void
  change: (next: Target | null, seats?: string[]) => Promise<void>
}) {
  const t = useTranslate()
  return (
    <div className="space-y-1 px-2 text-xs">
      <p>
        {t(
          'bots.groups.workspace.scope',
          'The selected member reads one UTF-8 .txt file (up to 16 KiB) in the workspace root and shares the summary with the main chat.'
        )}
      </p>
      <select
        className="w-full"
        disabled={saving || hasPendingRead}
        value={seat}
        onChange={(e) => setSeat(e.target.value)}
        aria-label={t('bots.groups.workspace.restrict', 'Read-only member')}
      >
        <option value="">{t('bots.groups.workspace.restrict', 'Read-only member')}</option>
        {group.members.map((m) => (
          <option key={m.sessionId} value={m.sessionId}>
            {members.find((b) => b.id === m.botId)?.name ?? m.botId}
          </option>
        ))}
      </select>
      {seat && snapshot.readOnlySeats?.includes(seat) ? (
        <>
          <input
            className="w-full"
            disabled={saving || hasPendingRead}
            placeholder={t('bots.groups.workspace.fileExample', 'example.txt')}
            value={file}
            onChange={(e) => setFile(e.target.value)}
            aria-label={t('bots.groups.workspace.textFile', 'Text file in workspace root')}
          />
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              size="xs"
              disabled={saving || !file}
              onClick={() => void sendRead()}
            >
              {hasPendingRead
                ? t('bots.groups.workspace.verifyOriginalRead', 'Verify original delivery')
                : t('bots.groups.workspace.readFile', 'Read this file for the group')}
            </Button>
            {hasPendingRead && pendingNotFound ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => void resendOriginalRead()}
              >
                {t('bots.groups.workspace.resendOriginalRead', 'Resend with original ID')}
              </Button>
            ) : null}
            {hasPendingRead ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={discardPendingRead}
              >
                {t('bots.groups.workspace.discardPendingRead', 'Discard pending request')}
              </Button>
            ) : null}
          </div>
        </>
      ) : seat ? (
        <Button
          type="button"
          size="xs"
          disabled={saving}
          onClick={() => void change(target, [...(snapshot.readOnlySeats ?? []), seat])}
        >
          {t('bots.groups.workspace.limit', 'Limit to explicit text reads')}
        </Button>
      ) : null}
    </div>
  )
}

export function WorkspaceConfirmPanel({
  replacement,
  selected,
  rows,
  missing,
  saving,
  onCancel,
  onConfirm
}: {
  replacement: Target | undefined
  selected: ChoiceRow | undefined
  rows: readonly ChoiceRow[]
  missing: string
  saving: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2 p-3 text-sm">
      <p>
        {replacement
          ? t(
              'bots.groups.workspace.move',
              'Change the default from {{from}} to {{to}}? Existing tasks stay in their original workspace.',
              {
                from: distinctLabel(selected) ?? missing,
                to: distinctLabel(rows.find((r) => same(r.folder, replacement))) ?? missing
              }
            )
          : t(
              'bots.groups.workspace.confirm',
              'Clear this group’s default workspace? The folder stays on disk.'
            )}
      </p>
      <div className="flex justify-end gap-2">
        <Button
          autoFocus
          type="button"
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={onCancel}
        >
          {t('bots.groups.workspace.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="xs" disabled={saving} onClick={onConfirm}>
          {replacement
            ? t('bots.groups.workspace.apply', 'Confirm change')
            : t('bots.groups.workspace.clear', 'Clear workspace')}
        </Button>
      </div>
    </div>
  )
}

export function WorkspacePickerCommandList({
  search,
  saving,
  loading,
  problem,
  rows,
  selected,
  target,
  offline,
  missing,
  confirmReplacement,
  onSelect,
  onRequestClear
}: {
  search: string
  saving: boolean
  loading: boolean
  problem: string
  rows: readonly ChoiceRow[]
  selected: ChoiceRow | undefined
  target: Target | null
  offline: string
  missing: string
  confirmReplacement?: boolean
  onSelect: (folder: Snapshot['folders'][number], needsConfirm: boolean) => void
  onRequestClear: () => void
}) {
  const t = useTranslate()
  return (
    <Command
      label={search}
      vimBindings={false}
      onKeyDownCapture={(event) => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
          event.stopPropagation()
        }
      }}
      filter={(_id, query, keywords) =>
        keywords?.some((word) =>
          word.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
        )
          ? 1
          : 0
      }
    >
      <p className="whitespace-normal px-2 text-xs">
        {t(
          'bots.groups.workspace.future',
          'Only new requests change. Queued and running tasks and their follow-ups keep their original workspace.'
        )}
      </p>
      <CommandInput placeholder={search} disabled={saving} />
      <CommandList className="max-h-56">
        <CommandEmpty>{t('bots.groups.workspace.empty', 'No matching folders')}</CommandEmpty>
        {rows.map(({ folder, label: parent, ambiguous }, index) => {
          const reason = ambiguous
            ? t('bots.groups.workspace.ambiguous', 'Indistinguishable folders')
            : folder.unavailable === 'offline'
              ? offline
              : folder.unavailable
                ? missing
                : ''
          const identity = JSON.stringify([folder.hostId, folder.id])
          return (
            <CommandItem
              key={identity}
              value={String(index)}
              keywords={[folder.name, folder.device, parent]}
              disabled={loading || saving || !!reason || !!problem}
              onSelect={() => {
                const sameNameSwitch =
                  !!selected &&
                  selected.folder.name.trim().toLocaleLowerCase() ===
                    folder.name.trim().toLocaleLowerCase()
                onSelect(
                  folder,
                  Boolean(target && !same(target, folder) && (confirmReplacement || sameNameSwitch))
                )
              }}
            >
              {same(folder, target ?? null) ? (
                <Check aria-label={t('bots.groups.workspace.current', 'Current workspace')} />
              ) : null}
              <span className="min-w-0 whitespace-normal wrap-anywhere">
                <span className="block font-medium">{folder.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {folder.device} · {parent}
                </span>
                {reason ? <span className="block text-xs">{reason}</span> : null}
              </span>
            </CommandItem>
          )
        })}
      </CommandList>
      {target ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading || saving || !!problem}
          onClick={onRequestClear}
        >
          {t('bots.groups.workspace.clear', 'Clear workspace')}
        </Button>
      ) : null}
    </Command>
  )
}
