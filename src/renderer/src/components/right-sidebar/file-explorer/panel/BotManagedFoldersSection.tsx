import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Bot as BotIcon,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename, dirname } from '@/lib/path'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  addBotManagedFolders,
  BOT_MAX_MANAGED_FOLDERS,
  normalizeBotManagedFolders,
  removeBotManagedFolder
} from '../../../../../../shared/bots/bot-managed-folders'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { useBotManagedFoldersSectionCollapsed } from '../navigation/bot-explorer-folder-store'

type BotManagedFoldersSectionProps = {
  bot: Bot
  botHomePath: string | null
  selectedFolderPath: string | null
  onSelectFolderPath: (folderPath: string | null) => void
}

function formatFolderLabel(
  folderPath: string,
  duplicateNames: ReadonlySet<string>
): {
  name: string
  parentHint: string | null
} {
  const name = basename(folderPath) || folderPath
  if (!duplicateNames.has(name.toLowerCase())) {
    return { name, parentHint: null }
  }
  const parent = dirname(folderPath)
  const parentName = parent && parent !== folderPath ? basename(parent) : ''
  return { name, parentHint: parentName || parent || null }
}

async function saveBotManagedFolders(args: {
  bot: Bot
  nextFolders: string[]
  fallbackError: string
  setSaving: (saving: boolean) => void
  onSuccess: () => void
}): Promise<void> {
  const { bot, nextFolders, fallbackError, setSaving, onSuccess } = args
  setSaving(true)
  try {
    await updateBot(bot, { managedFolders: nextFolders })
    onSuccess()
  } catch (error) {
    toast.error(error instanceof Error && error.message ? error.message : fallbackError)
  } finally {
    setSaving(false)
  }
}

/** Lists the bot's own home folder alongside user-added managed folders for switching the Explorer root. */
export function BotManagedFoldersSection({
  bot,
  botHomePath,
  selectedFolderPath,
  onSelectFolderPath
}: BotManagedFoldersSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [collapsed, setCollapsed] = useBotManagedFoldersSectionCollapsed()
  const [saving, setSaving] = useState(false)
  const managedFolders = useMemo(
    () => normalizeBotManagedFolders(bot.managedFolders),
    [bot.managedFolders]
  )
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const folder of managedFolders) {
      const key = (basename(folder) || folder).toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const duplicates = new Set<string>()
    for (const [key, count] of counts) {
      if (count > 1) {
        duplicates.add(key)
      }
    }
    return duplicates
  }, [managedFolders])

  const selectedKey = selectedFolderPath
    ? normalizeRuntimePathForComparison(selectedFolderPath)
    : null
  const selectedFolderPathRef = useRef(selectedFolderPath)
  useLayoutEffect(() => {
    selectedFolderPathRef.current = selectedFolderPath
  }, [selectedFolderPath])
  const homeKey = botHomePath ? normalizeRuntimePathForComparison(botHomePath) : null
  const canAddMore = managedFolders.length < BOT_MAX_MANAGED_FOLDERS

  const handleAddFolders = useCallback(async () => {
    if (saving) {
      return
    }
    if (!canAddMore) {
      toast.error(
        t('bots.files.maxFoldersReached', 'You can attach up to {{max}} folders per bot.', {
          max: BOT_MAX_MANAGED_FOLDERS
        })
      )
      return
    }
    let picked: string[]
    try {
      picked = await window.api.repos.pickFolders()
    } catch {
      return
    }
    if (!picked || picked.length === 0) {
      return
    }
    const filtered = picked.filter(
      (folder) => !homeKey || normalizeRuntimePathForComparison(folder) !== homeKey
    )
    if (filtered.length === 0) {
      onSelectFolderPath(null)
      toast.info(t('bots.files.alreadyBotHome', 'This folder is already the bot’s own folder.'))
      return
    }
    const normalizedPicked = normalizeBotManagedFolders(filtered)
    const firstPicked = normalizedPicked[0] ?? null
    const existingKeys = new Set(managedFolders.map(normalizeRuntimePathForComparison))
    const uniqueNewPicked = normalizedPicked.filter(
      (entry) => !existingKeys.has(normalizeRuntimePathForComparison(entry))
    )
    if (uniqueNewPicked.length === 0) {
      if (firstPicked) {
        onSelectFolderPath(firstPicked)
      }
      return
    }
    if (managedFolders.length + uniqueNewPicked.length > BOT_MAX_MANAGED_FOLDERS) {
      toast.error(
        t('bots.files.maxFoldersReached', 'You can attach up to {{max}} folders per bot.', {
          max: BOT_MAX_MANAGED_FOLDERS
        })
      )
      return
    }
    const nextFolders = addBotManagedFolders(managedFolders, uniqueNewPicked)
    await saveBotManagedFolders({
      bot,
      nextFolders,
      fallbackError: t('bots.files.addFolderFailed', 'Could not add folder.'),
      setSaving,
      onSuccess: () => {
        if (collapsed) {
          setCollapsed(false)
        }
        if (firstPicked) {
          onSelectFolderPath(firstPicked)
        }
      }
    })
  }, [
    bot,
    canAddMore,
    collapsed,
    homeKey,
    managedFolders,
    onSelectFolderPath,
    saving,
    setCollapsed,
    t
  ])

  const handleRemoveFolder = useCallback(
    async (folderPath: string, event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (saving) {
        return
      }
      const nextFolders = removeBotManagedFolder(managedFolders, folderPath)
      const removedKey = normalizeRuntimePathForComparison(folderPath)
      await saveBotManagedFolders({
        bot,
        nextFolders,
        fallbackError: t('bots.files.removeFolderFailed', 'Could not remove folder.'),
        setSaving,
        onSuccess: () => {
          const currentSelected = selectedFolderPathRef.current
          if (
            currentSelected &&
            normalizeRuntimePathForComparison(currentSelected) === removedKey
          ) {
            onSelectFolderPath(null)
          }
        }
      })
    },
    [bot, managedFolders, onSelectFolderPath, saving, t]
  )

  return (
    <div data-bot-managed-folders="" className="border-b border-border">
      <div className="flex h-7 min-h-7 items-center gap-1 px-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 rounded-sm py-0.5 text-left text-2xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? (
            <ChevronRight className="size-3 shrink-0" />
          ) : (
            <ChevronDown className="size-3 shrink-0" />
          )}
          <span className="truncate">{t('bots.files.foldersHeading', 'Folders')}</span>
          {managedFolders.length > 0 ? (
            <span className="shrink-0 font-normal tabular-nums text-muted-foreground/80">
              {managedFolders.length + 1}
            </span>
          ) : null}
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              data-bot-add-managed-folder=""
              disabled={saving}
              aria-label={t('bots.files.addFolder', 'Add folder')}
              onClick={() => void handleAddFolders()}
            >
              <Plus className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('bots.files.addManagedFolderTooltip', 'Add folder managed by this bot')}
          </TooltipContent>
        </Tooltip>
      </div>
      {collapsed ? null : (
        <div className="max-h-36 overflow-y-auto px-1 pb-1.5 scrollbar-sleek">
          <button
            type="button"
            data-bot-folder-row="home"
            data-current={selectedKey === null ? 'true' : undefined}
            title={botHomePath ?? undefined}
            onClick={() => onSelectFolderPath(null)}
            className={cn(
              'flex h-6 w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              selectedKey === null
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">
              {t('bots.files.botFilesTitle', 'Bot files')}
            </span>
          </button>
          {managedFolders.map((folderPath) => {
            const isSelected =
              selectedKey !== null && normalizeRuntimePathForComparison(folderPath) === selectedKey
            const { name, parentHint } = formatFolderLabel(folderPath, duplicateNames)
            return (
              <div
                key={folderPath}
                data-bot-folder-row="managed"
                data-current={isSelected ? 'true' : undefined}
                className={cn(
                  'group flex h-6 w-full min-w-0 items-center rounded-sm pr-0.5 transition-colors hover:bg-accent',
                  isSelected
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <button
                  type="button"
                  title={folderPath}
                  onClick={() => onSelectFolderPath(folderPath)}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {isSelected ? (
                    <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 truncate">{name}</span>
                  {parentHint ? (
                    <span className="shrink-0 truncate text-2xs font-normal text-muted-foreground/75">
                      {parentHint}
                    </span>
                  ) : null}
                </button>
                <span className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="icon-xs"
                        disabled={saving}
                        aria-label={t('bots.files.removeFolderAria', 'Remove {{name}}', { name })}
                        className="size-5"
                        onClick={(event) => void handleRemoveFolder(folderPath, event)}
                      >
                        <X className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="left" sideOffset={4}>
                      {t('bots.files.removeFolderTooltip', 'Remove from bot folders')}
                    </TooltipContent>
                  </Tooltip>
                </span>
              </div>
            )
          })}
          {managedFolders.length === 0 ? (
            <button
              type="button"
              data-bot-add-managed-folder-empty=""
              disabled={saving}
              onClick={() => void handleAddFolders()}
              className="mt-0.5 flex h-6 w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            >
              <FolderPlus className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {t('bots.files.addFolderAction', 'Add folder…')}
              </span>
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}
