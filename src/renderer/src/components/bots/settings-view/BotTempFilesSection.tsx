// Bot settings subpage: dedicated temporary folder, retention days, pinned home files, and dry-run clean-up.
import { useEffect, useMemo, useState } from 'react'
import { FolderClock, FolderOpen, PinOff, Play, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import type { Bot } from '#shared/bot-types'
import {
  BOT_TEMP_DIR_ENV,
  BOT_TEMP_RETENTION_DAYS_PRESETS,
  togglePinnedHomeFile,
  type BotTempCleanupResult,
  type BotTempCleanupSkipReason,
  type BotTempFolderInfo
} from '#shared/bots/temp-files/bot-temp-files'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

type PreviewSnapshot = {
  result: BotTempCleanupResult
  botId: string
  retentionDays: number | null
  pinnedKey: string
}

type BusyAction = 'preview' | 'move' | 'delete' | 'all' | null

const RETENTION_OFF_VALUE = 'off'

async function fetchCleanupPreview(
  bot: Bot,
  retentionDays: number | null,
  pinnedKey: string
): Promise<{ snapshot?: PreviewSnapshot; error?: string }> {
  try {
    const result = await callBotRpc(bot, 'bots.files.cleanup', {
      botId: bot.id,
      dryRun: true,
      moveHomeClutter: true,
      cleanExpiredTemp: true
    })
    return { snapshot: { result, botId: bot.id, retentionDays, pinnedKey } }
  } catch (error: unknown) {
    return { error: botErrorMessage(error) }
  }
}

async function executeCleanupAndRefresh(
  bot: Bot,
  mode: 'move' | 'delete' | 'all',
  retentionDays: number | null,
  pinnedKey: string
): Promise<{
  moved?: number
  deleted?: number
  snapshot?: PreviewSnapshot
  error?: string
}> {
  try {
    const result = await callBotRpc(bot, 'bots.files.cleanup', {
      botId: bot.id,
      dryRun: false,
      moveHomeClutter: mode === 'move' || mode === 'all',
      cleanExpiredTemp: mode === 'delete' || mode === 'all'
    })
    const refreshed = await callBotRpc(bot, 'bots.files.cleanup', {
      botId: bot.id,
      dryRun: true,
      moveHomeClutter: true,
      cleanExpiredTemp: true
    })
    return {
      moved: result.movedToTemp.length,
      deleted: result.deletedFromTemp.length,
      snapshot: { result: refreshed, botId: bot.id, retentionDays, pinnedKey }
    }
  } catch (error: unknown) {
    return { error: botErrorMessage(error) }
  }
}

function BotTempFolderGroup({
  info,
  loadError,
  retentionDays,
  retentionChoices,
  update
}: {
  info: BotTempFolderInfo | null
  loadError: string | null
  retentionDays: number | null
  retentionChoices: readonly number[]
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const retentionLabel = t(
    'bots.settingsView.tempFiles.retentionTitle',
    'Auto-clean temporary folder'
  )
  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.tempFiles.folderGroup', 'Temporary folder')}
      foot={t(
        'bots.settingsView.tempFiles.folderFoot',
        'Stored outside this bot’s home folder and exposed to its sessions and workers as {{env}}.',
        { env: BOT_TEMP_DIR_ENV }
      )}
    >
      <SettingsInsetRow
        icon={<FolderOpen />}
        title={t('bots.settingsView.tempFiles.folderPath', 'Temporary folder path')}
        detail={
          info?.tempDir ??
          loadError ??
          t('bots.settingsView.tempFiles.loadingPath', 'Loading folder path…')
        }
        wrapDetail
        end={
          info?.tempDir ? (
            <CopyTextButton
              size="icon-sm"
              text={info.tempDir}
              writeText={copyPathText}
              label={t('bots.settingsView.copyPath', 'Copy path')}
            />
          ) : undefined
        }
      />
      <SettingsInsetRow
        icon={<FolderClock />}
        title={retentionLabel}
        detail={t(
          'bots.settingsView.tempFiles.retentionDetail',
          'Automatically delete files in the temporary folder older than this many days. Home files are never moved automatically.'
        )}
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            value={retentionDays === null ? RETENTION_OFF_VALUE : String(retentionDays)}
            onValueChange={(next) => {
              if (next === RETENTION_OFF_VALUE) {
                void update({ tempRetentionDays: null })
                return
              }
              const parsed = Number(next)
              if (Number.isInteger(parsed) && parsed >= 1) {
                void update({ tempRetentionDays: parsed })
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={retentionLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={RETENTION_OFF_VALUE}>
                {t('bots.settingsPage.off', 'Off')}
              </SelectItem>
              {retentionChoices.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {t('bots.settingsView.tempFiles.days', '{{count}} days', {
                    count: days,
                    defaultValue_one: '{{count}} day'
                  })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsInsetGroup>
  )
}

function BotPinnedHomeFilesGroup({
  pinnedFiles,
  onUnpin
}: {
  pinnedFiles: readonly string[]
  onUnpin: (name: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.tempFiles.pinnedGroup', 'Pinned home files')}
      foot={t(
        'bots.settingsView.tempFiles.pinnedFoot',
        'Built-in bot files (SOUL.md, MEMORY.md, memory/, AGENTS.md, CLAUDE.md, bot.json) and pinned entries stay in the home folder during tidying. Right-click a top-level file in the Files tab to pin or unpin it.'
      )}
    >
      {pinnedFiles.length === 0 ? (
        <SettingsInsetRow
          title={t('bots.settingsView.tempFiles.noPinned', 'No pinned files')}
          muted
        />
      ) : (
        pinnedFiles.map((name) => (
          <SettingsInsetRow
            key={name}
            title={name}
            end={
              <Button variant="ghost" size="xs" onClick={() => onUnpin(name)}>
                <PinOff className="size-3.5" />
                {t('bots.settingsView.tempFiles.unpin', 'Unpin')}
              </Button>
            }
          />
        ))
      )}
    </SettingsInsetGroup>
  )
}

function useSkipReasonLabel(): (reason: BotTempCleanupSkipReason) => string {
  const t = useTranslate()
  return (reason) => {
    switch (reason) {
      case 'home_keep':
        return t('bots.settingsView.tempFiles.skipReason.homeKeep', 'Bot home file')
      case 'pinned':
        return t('bots.settingsView.tempFiles.skipReason.pinned', 'Pinned')
      case 'git_worktree':
        return t('bots.settingsView.tempFiles.skipReason.gitWorktree', 'Git worktree')
      case 'symlink':
        return t('bots.settingsView.tempFiles.skipReason.symlink', 'Symlink')
      case 'in_use':
        return t('bots.settingsView.tempFiles.skipReason.inUse', 'In use')
      case 'within_retention':
        return t('bots.settingsView.tempFiles.skipReason.withinRetention', 'Within retention')
    }
  }
}

function BotTempCleanupPreviewResults({
  preview
}: {
  preview: BotTempCleanupResult
}): React.JSX.Element {
  const t = useTranslate()
  const skipReasonLabel = useSkipReasonLabel()
  const notableSkips = preview.skipped.filter((item) => item.reason !== 'home_keep')
  const homeKeepCount = preview.skipped.length - notableSkips.length
  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-2.5">
      {preview.toMoveToTemp.length === 0 && preview.toDeleteFromTemp.length === 0 ? (
        <p className="text-muted-foreground">
          {t(
            'bots.settingsView.tempFiles.nothingPlanned',
            'Dry run complete: nothing to move or delete.'
          )}
        </p>
      ) : null}

      {preview.toMoveToTemp.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">
            {t(
              'bots.settingsView.tempFiles.plannedMoves',
              'Would move from home to temporary folder ({{count}})',
              { count: preview.toMoveToTemp.length }
            )}
          </p>
          <ul className="scrollbar-sleek max-h-36 space-y-0.5 overflow-y-auto rounded-md border border-border px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
            {preview.toMoveToTemp.map((item) => (
              <li key={item.sourcePath} className="truncate">
                {item.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {preview.toDeleteFromTemp.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">
            {t(
              'bots.settingsView.tempFiles.plannedDeletes',
              'Would delete from temporary folder ({{count}})',
              { count: preview.toDeleteFromTemp.length }
            )}
          </p>
          <ul className="scrollbar-sleek max-h-36 space-y-0.5 overflow-y-auto rounded-md border border-border px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
            {preview.toDeleteFromTemp.map((item) => (
              <li key={item.path} className="truncate">
                {item.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {notableSkips.length > 0 || homeKeepCount > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-muted-foreground">
            {t('bots.settingsView.tempFiles.skippedHeading', 'Protected / skipped ({{count}})', {
              count: notableSkips.length + homeKeepCount
            })}
          </p>
          {homeKeepCount > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'bots.settingsView.tempFiles.homeKeepSummary',
                '{{count}} built-in bot home files kept.',
                {
                  count: homeKeepCount,
                  defaultValue_one: '{{count}} built-in bot home file kept.'
                }
              )}
            </p>
          ) : null}
          {notableSkips.length > 0 ? (
            <ul className="scrollbar-sleek max-h-32 space-y-0.5 overflow-y-auto rounded-md border border-border px-2 py-1.5 text-[11px] text-muted-foreground">
              {notableSkips.map((item) => (
                <li
                  key={`${item.location}:${item.path}:${item.reason}`}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="truncate font-mono">{item.name}</span>
                  <span className="shrink-0">{skipReasonLabel(item.reason)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function BotTempCleanupPreviewGroup({
  activePreview,
  busyAction,
  onPreview,
  onExecute
}: {
  activePreview: BotTempCleanupResult | null
  busyAction: BusyAction
  onPreview: () => void
  onExecute: (mode: 'move' | 'delete' | 'all') => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.tempFiles.cleanupGroup', 'Preview & clean-up')}
      foot={t(
        'bots.settingsView.tempFiles.cleanupFoot',
        'Run a dry run first to inspect every file that would move or delete. Git worktrees, symlinks, pinned entries, and files in use are always skipped.'
      )}
    >
      <div data-inset-row="" className="flex flex-col gap-3 px-3 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={busyAction !== null} onClick={onPreview}>
            <Search className="size-3.5" />
            {busyAction === 'preview'
              ? t('bots.settingsView.tempFiles.previewing', 'Checking files…')
              : t('bots.settingsView.tempFiles.previewAction', 'Preview clean-up (Dry run)')}
          </Button>
          {activePreview && activePreview.toMoveToTemp.length > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => onExecute('move')}
            >
              <Play className="size-3.5" />
              {t('bots.settingsView.tempFiles.moveClutterAction', 'Move clutter to temp')}
            </Button>
          ) : null}
          {activePreview && activePreview.toDeleteFromTemp.length > 0 ? (
            <Button
              variant="destructive"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => onExecute('delete')}
            >
              <Trash2 className="size-3.5" />
              {t('bots.settingsView.tempFiles.deleteExpiredAction', 'Delete expired temp')}
            </Button>
          ) : null}
          {activePreview &&
          activePreview.toMoveToTemp.length > 0 &&
          activePreview.toDeleteFromTemp.length > 0 ? (
            <Button
              variant="default"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => onExecute('all')}
            >
              {t('bots.settingsView.tempFiles.cleanUpAllAction', 'Clean up')}
            </Button>
          ) : null}
        </div>
        {activePreview ? <BotTempCleanupPreviewResults preview={activePreview} /> : null}
      </div>
    </SettingsInsetGroup>
  )
}

export function BotTempFilesSection({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const [info, setInfo] = useState<BotTempFolderInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [previewSnapshot, setPreviewSnapshot] = useState<PreviewSnapshot | null>(null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)

  const retentionDays = bot.tempRetentionDays ?? null
  const pinnedFiles = bot.pinnedHomeFiles ?? []
  const pinnedKey = pinnedFiles.join('\0')

  useEffect(() => {
    let active = true
    setLoadError(null)
    void callBotRpc({ hostId: bot.hostId }, 'bots.files.tempInfo', { botId: bot.id })
      .then((result) => {
        if (active) {
          setInfo(result)
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(botErrorMessage(error))
        }
      })
    return () => {
      active = false
    }
  }, [bot.id, bot.hostId])

  const retentionChoices = useMemo(() => {
    const base: number[] = [...BOT_TEMP_RETENTION_DAYS_PRESETS]
    if (retentionDays !== null && !base.includes(retentionDays)) {
      base.push(retentionDays)
      base.sort((a, b) => a - b)
    }
    return base
  }, [retentionDays])

  const activePreview =
    previewSnapshot &&
    previewSnapshot.botId === bot.id &&
    previewSnapshot.retentionDays === retentionDays &&
    previewSnapshot.pinnedKey === pinnedKey
      ? previewSnapshot.result
      : null

  const runPreview = async (): Promise<void> => {
    setBusyAction('preview')
    const outcome = await fetchCleanupPreview(bot, retentionDays, pinnedKey)
    setBusyAction(null)
    if (outcome.error) {
      toast.error(outcome.error)
      return
    }
    if (outcome.snapshot) {
      setPreviewSnapshot(outcome.snapshot)
    }
  }

  const runExecute = async (mode: 'move' | 'delete' | 'all'): Promise<void> => {
    setBusyAction(mode)
    const outcome = await executeCleanupAndRefresh(bot, mode, retentionDays, pinnedKey)
    setBusyAction(null)
    if (outcome.error) {
      toast.error(outcome.error)
      return
    }
    toast.success(
      t(
        'bots.settingsView.tempFiles.cleanupDone',
        'Moved {{moved}} item(s) to temporary folder and deleted {{deleted}} expired item(s).',
        { moved: outcome.moved ?? 0, deleted: outcome.deleted ?? 0 }
      )
    )
    if (outcome.snapshot) {
      setPreviewSnapshot(outcome.snapshot)
    }
  }

  return (
    <>
      <BotTempFolderGroup
        info={info}
        loadError={loadError}
        retentionDays={retentionDays}
        retentionChoices={retentionChoices}
        update={update}
      />
      <BotPinnedHomeFilesGroup
        pinnedFiles={pinnedFiles}
        onUnpin={(name) =>
          void update({ pinnedHomeFiles: togglePinnedHomeFile(bot.pinnedHomeFiles, name, false) })
        }
      />
      <BotTempCleanupPreviewGroup
        activePreview={activePreview}
        busyAction={busyAction}
        onPreview={() => void runPreview()}
        onExecute={(mode) => void runExecute(mode)}
      />
    </>
  )
}
