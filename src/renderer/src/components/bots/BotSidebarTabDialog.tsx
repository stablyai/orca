import React, { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import {
  BOT_SIDEBAR_TAB_MAX_MEMBERS,
  BOT_SIDEBAR_TAB_NAME_MAX_LENGTH,
  createBotSidebarTab,
  normalizeBotSidebarTabName,
  updateBotSidebarTab,
  type BotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { BotAvatar } from './BotAvatar'
import { BotGroupFaces } from './BotGroupFaces'
import { BotGroupMemberHostGroup } from './BotGroupMemberRow'
import { BotPickFilter, BotPickRow, BotPickRows, FILTER_FROM, filterByName } from './BotPickList'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'

export type BotSidebarTabDialogTarget =
  | { mode: 'create'; initialEntryKeys?: readonly string[] }
  | { mode: 'edit'; tab: BotSidebarTab }

export function BotSidebarTabDialog({
  target,
  onDeleteTab,
  onClose
}: {
  target: BotSidebarTabDialogTarget
  onDeleteTab: (tab: BotSidebarTab) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const groups = useBotGroups()
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const setBotSidebarTabs = appStoreActions.setBotSidebarTabs
  const entries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const manyHosts = useMemo(
    () =>
      new Set(
        entries.map((entry) => (entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId))
      ).size > 1,
    [entries]
  )
  const botsById = useMemo(() => new Map<string, Bot>(bots.map((bot) => [bot.id, bot])), [bots])

  const isEdit = target.mode === 'edit'
  const initialKeys = isEdit ? target.tab.entryKeys : (target.initialEntryKeys ?? [])
  const [name, setName] = useState(isEdit ? target.tab.name : '')
  const [selected, setSelected] = useState<string[]>(() => [...initialKeys])
  const [query, setQuery] = useState('')
  const [popped, setPopped] = useState<string | null>(null)

  const trimmedName = normalizeBotSidebarTabName(name)
  const loadedKeySet = useMemo(() => new Set(entries.map((entry) => entry.id)), [entries])
  // Preserve memberships for entries on currently disconnected remote hosts.
  const unloadedSelectedKeys = useMemo(
    () => selected.filter((key) => !loadedKeySet.has(key)),
    [selected, loadedKeySet]
  )
  const visibleSelectedCount = selected.length - unloadedSelectedKeys.length
  const atMemberLimit = selected.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS

  const shownEntries = useMemo(
    () =>
      filterByName(entries, query, (entry) =>
        entry.kind === 'bot' ? entry.bot.name : entry.group.name
      ),
    [entries, query]
  )
  const shownByHost = useMemo(
    () =>
      Map.groupBy(shownEntries, (entry) =>
        entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
      ),
    [shownEntries]
  )
  const showFilter = entries.length > FILTER_FROM || query.trim() !== ''
  const noMatches = shownEntries.length === 0 && query.trim() !== ''

  const toggle = (entryKey: string): void => {
    const on = selected.includes(entryKey)
    if (!on && selected.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS) {
      return
    }
    setSelected(on ? selected.filter((item) => item !== entryKey) : [...selected, entryKey])
    setPopped(on ? null : entryKey)
  }

  const unchanged =
    isEdit &&
    trimmedName === target.tab.name &&
    selected.length === target.tab.entryKeys.length &&
    selected.every((key, index) => key === target.tab.entryKeys[index])

  const save = (): void => {
    if (!trimmedName || unchanged) {
      return
    }
    if (isEdit) {
      setBotSidebarTabs((current) =>
        updateBotSidebarTab(current, target.tab.id, { name: trimmedName, entryKeys: selected })
      )
    } else {
      setBotSidebarTabs((current) =>
        createBotSidebarTab(
          current,
          { id: createNonSecureContextUuid(), name: trimmedName, entryKeys: selected },
          { activate: true }
        )
      )
    }
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent scrollable density="compact" className="sm:max-w-md">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle size="compact" className="mr-6">
            {isEdit ? t('bots.tabs.editTitle', 'Edit tab') : t('bots.tabs.createTitle', 'New tab')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.tabs.dialogDescription',
              'Filter the Bots sidebar without changing group chats or bot settings. A bot can belong to multiple tabs.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5">
          <Label htmlFor="bot-sidebar-tab-name">{t('bots.tabs.nameLabel', 'Name')}</Label>
          <Input
            id="bot-sidebar-tab-name"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={name}
            maxLength={BOT_SIDEBAR_TAB_NAME_MAX_LENGTH}
            placeholder={t('bots.tabs.namePlaceholder', 'e.g. Dev, Content, Ops')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault()
                save()
              }
            }}
          />
        </div>

        <div className="grid min-h-0 gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label id="bot-sidebar-tab-members">
              {t('bots.tabs.membersLabel', 'Bots & groups')}
            </Label>
            <span className="text-xs text-muted-foreground tabular-nums">
              {atMemberLimit
                ? t('bots.tabs.memberLimitReached', '{{count}} / {{max}} limit reached', {
                    count: selected.length,
                    max: BOT_SIDEBAR_TAB_MAX_MEMBERS
                  })
                : visibleSelectedCount > 0
                  ? t('bots.tabs.selectedCount', '{{count}} selected', {
                      count: visibleSelectedCount
                    })
                  : null}
            </span>
          </div>

          {showFilter ? <BotPickFilter value={query} onChange={setQuery} compact /> : null}

          <BotPickRows role="group" labelledBy="bot-sidebar-tab-members" compact>
            {entries.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                {t('bots.tabs.noBotsYet', 'No bots yet. You can add bots to this tab later.')}
              </p>
            ) : noMatches ? (
              <p
                role="status"
                aria-atomic="true"
                className="px-2 py-1.5 text-xs text-muted-foreground"
              >
                {t('bots.search.noMatches', 'No matches')}
              </p>
            ) : (
              [...shownByHost].map(([hostId, hostEntries]) => (
                <BotGroupMemberHostGroup
                  key={hostId}
                  hostId={hostId}
                  showLabel={manyHosts}
                  renderMembers={(hostLabel) =>
                    hostEntries.map((entry) => {
                      const on = selected.includes(entry.id)
                      const disabled = !on && atMemberLimit
                      if (entry.kind === 'bot') {
                        return (
                          <BotPickRow
                            key={entry.id}
                            role="checkbox"
                            aria-checked={on}
                            aria-label={hostLabel ? `${entry.bot.name} ${hostLabel}` : undefined}
                            disabled={disabled}
                            indicator="checkbox"
                            picture={
                              <BotAvatar bot={entry.bot} className="size-7 rounded-md text-xs" />
                            }
                            name={entry.bot.name}
                            on={on}
                            pop={popped === entry.id}
                            onClick={() => toggle(entry.id)}
                          />
                        )
                      }
                      const members = botGroupMemberBots(entry.group, botsById)
                      return (
                        <BotPickRow
                          key={entry.id}
                          role="checkbox"
                          aria-checked={on}
                          aria-label={hostLabel ? `${entry.group.name} ${hostLabel}` : undefined}
                          disabled={disabled}
                          indicator="checkbox"
                          picture={
                            <BotGroupFaces
                              faces={botGroupFaces(members, (bot) => bot.id)}
                              className="size-7"
                              slot={28}
                            />
                          }
                          name={entry.group.name}
                          detail={t('bots.tabs.groupKind', 'Group chat')}
                          on={on}
                          pop={popped === entry.id}
                          onClick={() => toggle(entry.id)}
                        />
                      )
                    })
                  }
                />
              ))
            )}
          </BotPickRows>
        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end">
          {isEdit ? (
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              className="mr-auto"
              onClick={() => {
                onDeleteTab(target.tab)
                onClose()
              }}
            >
              {t('bots.tabs.delete', 'Delete tab')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('bots.groups.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={!trimmedName || unchanged} onClick={save}>
            {isEdit ? t('bots.groups.save', 'Save') : t('bots.groups.create', 'Create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
