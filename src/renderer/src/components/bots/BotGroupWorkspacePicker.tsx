import { useMemo, useRef } from 'react'
import { ChevronDown, Folder } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { useBotGroupMembers } from './use-bot-group-members'
import {
  same,
  distinguish,
  usePickerState,
  type Target,
  type Snapshot
} from './bot-group-workspace-options'
import {
  WorkspaceConfirmPanel,
  WorkspacePickerCommandList,
  WorkspaceReadOnlyPanel
} from './BotGroupWorkspacePickerPanels'

type GroupKey = Pick<BotGroup, 'hostId' | 'id'>
export type GroupWorkspaceSource = {
  confirmReplacement?: boolean
  initialFailure?: 'read' | 'offline'
  available?: (group: GroupKey) => Promise<boolean>
  read: (group: GroupKey) => Promise<Snapshot>
  save: (
    group: GroupKey,
    target: Target | null,
    expected: number,
    readOnlySeats?: string[]
  ) => Promise<number>
}

function resolvePickerSummary(args: {
  loading: boolean
  saving: boolean
  loadingLabel: string
  savingLabel: string
  choose: string
  offline: string
  missing: string
  groupDefault: string
  target: Target | null | undefined
  selected: ReturnType<typeof distinguish>[number] | undefined
}) {
  const status =
    args.selected?.folder.unavailable === 'offline'
      ? args.offline
      : args.target &&
          (!args.selected || args.selected.folder.unavailable || args.selected.ambiguous)
        ? args.missing
        : ''
  const label = args.loading
    ? args.loadingLabel
    : args.saving
      ? args.savingLabel
      : args.target
        ? (args.selected?.folder.name ?? args.missing)
        : args.choose
  const hint = !args.loading && !args.saving ? args.selected?.displayHint : undefined
  const spoken = [args.groupDefault, label, hint, status].filter(Boolean).join(' · ')
  const name = !args.loading && !args.saving && args.selected ? args.selected.displayName : label
  return { status, hint, spoken, name }
}

function WorkspacePathRow({
  shownPath,
  target,
  revision,
  onReveal,
  showLabel
}: {
  shownPath: string
  target: Target
  revision: number
  onReveal: (reveal: Target & { revision: number }) => void
  showLabel: string
}) {
  if (shownPath) {
    return <p className="p-2 text-xs wrap-anywhere">{shownPath}</p>
  }
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      onClick={() => onReveal({ ...target, revision })}
    >
      {showLabel}
    </Button>
  )
}

export function BotGroupWorkspacePicker({
  group,
  threadId,
  source
}: {
  threadId?: string
  group: BotGroup
  source: GroupWorkspaceSource
}) {
  const t = useTranslate()
  const members = useBotGroupMembers(group)
  const trigger = useRef<HTMLButtonElement>(null)
  const state = usePickerState(
    group,
    source,
    t,
    threadId,
    members,
    () => trigger.current?.closest('[data-native-chat-root]') ?? null
  )
  const rows = useMemo(() => distinguish(state.snapshot?.folders ?? []), [state.snapshot])
  const target = state.snapshot?.target
  const selected = rows.find((r) => same(r.folder, target ?? null))
  const { status, hint, spoken, name } = resolvePickerSummary({
    loading: state.loading,
    saving: state.saving,
    loadingLabel: state.loadingLabel,
    savingLabel: t('bots.groups.workspace.saving', 'Saving…'),
    choose: state.choose,
    offline: state.offline,
    missing: state.missing,
    groupDefault: state.groupDefault,
    target,
    selected
  })
  const showPathControl =
    state.open &&
    !state.problem &&
    !state.loading &&
    !state.saving &&
    !state.confirm &&
    !!target &&
    !!state.snapshot &&
    !!selected &&
    !status
  const showReadOnlyPanel =
    !threadId &&
    state.open &&
    !state.loading &&
    (!state.problem || state.hasPendingRead) &&
    !state.confirm &&
    !!selected &&
    !!target &&
    !!state.snapshot &&
    !status
  const retryMessage = state.problem ? (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <span role="alert" className="wrap-anywhere text-destructive">
        {state.problem}
      </span>
      <Button type="button" size="xs" variant="outline" onClick={() => void state.refresh()}>
        {state.retry}
      </Button>
    </div>
  ) : null

  return (
    <>
      <div className="flex w-full max-w-full min-w-0 flex-wrap items-center justify-center gap-1 text-xs text-chat-foreground-faint">
        <span className="shrink-0">
          {t('bots.groups.workspace.count', '{{count}} members', {
            count: state.count,
            defaultValue_one: '{{count}} member'
          })}
        </span>
        <Popover open={state.open} onOpenChange={state.toggle}>
          <span className="shrink-0">{state.groupDefault}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  ref={trigger}
                  type="button"
                  variant="ghost"
                  size="xs-compact"
                  className="h-auto min-h-6 min-w-0 max-w-full flex-wrap whitespace-normal wrap-anywhere"
                  aria-busy={state.loading || state.saving}
                  disabled={state.loading && !state.snapshot}
                  aria-label={spoken}
                >
                  <Folder aria-hidden />
                  <span className="min-w-0 max-w-full wrap-anywhere">{name}</span>
                  {hint ? <span className="min-w-0 max-w-full wrap-anywhere">· {hint}</span> : null}
                  {status && selected ? (
                    <span className="wrap-anywhere text-destructive">{status}</span>
                  ) : null}
                  <ChevronDown aria-hidden />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent className="max-w-[min(256px,calc(100vw-1.5rem))] wrap-anywhere">
              {spoken}
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            collisionBoundary={state.boundary}
            collisionPadding={12}
            aria-label={state.choose}
            className="w-[min(296px,calc(100vw-1.5rem))]"
            sideOffset={4}
          >
            {state.loading ? <p className="p-2 text-xs">{state.loadingLabel}</p> : null}
            {state.open && retryMessage}
            {showPathControl && target && state.snapshot ? (
              <WorkspacePathRow
                shownPath={state.shownPath}
                target={target}
                revision={state.snapshot.revision}
                onReveal={(reveal) => void state.refresh(reveal)}
                showLabel={t('bots.groups.workspace.showPath', 'Show selected folder path')}
              />
            ) : null}
            {threadId ? (
              <p className="px-2 text-xs">
                {t(
                  'bots.groups.workspace.topic',
                  'A topic uses the group default. File sharing is only available in the main chat.'
                )}
              </p>
            ) : null}
            {showReadOnlyPanel && target && state.snapshot ? (
              <WorkspaceReadOnlyPanel
                group={group}
                members={members}
                snapshot={state.snapshot}
                target={target}
                saving={state.saving}
                hasPendingRead={state.hasPendingRead}
                pendingNotFound={state.pendingNotFound}
                seat={state.seat}
                setSeat={state.setSeat}
                file={state.file}
                setFile={state.setFile}
                sendRead={state.sendRead}
                resendOriginalRead={state.resendOriginalRead}
                discardPendingRead={state.discardPendingRead}
                change={state.change}
              />
            ) : null}
            {state.loading || state.problem ? null : state.confirm ? (
              <WorkspaceConfirmPanel
                replacement={state.replacement}
                selected={selected}
                rows={rows}
                missing={state.missing}
                saving={state.saving}
                onCancel={() => {
                  state.setReplacement(undefined)
                  state.setConfirm(false)
                }}
                onConfirm={() => void state.change(state.replacement ?? null)}
              />
            ) : (
              <WorkspacePickerCommandList
                search={state.search}
                saving={state.saving}
                loading={state.loading}
                problem={state.problem}
                rows={rows}
                selected={selected}
                target={target ?? null}
                offline={state.offline}
                missing={state.missing}
                confirmReplacement={source.confirmReplacement}
                onSelect={(folder, needsConfirm) => {
                  if (needsConfirm) {
                    state.setReplacement({ id: folder.id, hostId: folder.hostId })
                    state.setConfirm(true)
                  } else {
                    void state.change({ id: folder.id, hostId: folder.hostId })
                  }
                }}
                onRequestClear={() => {
                  state.setShownPath('')
                  state.setConfirm(true)
                }}
              />
            )}
          </PopoverContent>
        </Popover>
      </div>
      <span role="status" className="sr-only">
        {spoken}
      </span>
      {!state.open && retryMessage}
    </>
  )
}
