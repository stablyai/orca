import React, { useMemo, useRef, useState } from 'react'
import { Check, MessageSquare } from 'lucide-react'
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
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  BOT_SQUAD_MAX_COUNT,
  BOT_SQUAD_MAX_MEMBERS,
  BOT_SQUAD_NAME_MAX_LENGTH,
  createBotSquad,
  linkBotSquadGroup,
  normalizeBotSquadName,
  renameBotSquad,
  squadForBotKey,
  updateBotSquadMembers,
  type BotSquad
} from '../../../../shared/bots/bot-squads'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { BotAvatar } from './BotAvatar'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

export type BotSquadDialogMode =
  | { kind: 'create'; initialBotKey?: string }
  | { kind: 'edit'; squad: BotSquad; focusName?: boolean }

export function BotSquadDialog({
  mode,
  bots,
  groups,
  onClose
}: {
  mode: BotSquadDialogMode
  bots: readonly Bot[]
  groups: readonly BotGroup[]
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const squads = useAppStoreKey('botSquads')
  const setBotSquads = appStoreActions.setBotSquads
  const editing = mode.kind === 'edit' ? mode.squad : null

  const [name, setName] = useState(editing?.name ?? '')
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() =>
    editing
      ? [...editing.memberKeys]
      : mode.kind === 'create' && mode.initialBotKey
        ? [mode.initialBotKey]
        : []
  )
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(editing?.groupKey ?? null)
  const [error, setError] = useState<string | null>(null)
  const radioRefs = useRef<(HTMLButtonElement | null)[]>([])

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys])
  const validName = normalizeBotSquadName(name)
  const atMemberLimit = selectedKeys.length >= BOT_SQUAD_MAX_MEMBERS
  const radioValues = useMemo<(string | null)[]>(
    () => [null, ...groups.map((group) => botSidebarEntryKey(group))],
    [groups]
  )
  const activeRadioIndex = Math.max(0, radioValues.indexOf(selectedGroupKey))

  const toggleBot = (key: string): void => {
    if (selectedSet.has(key)) {
      setError(null)
      setSelectedKeys((current) => current.filter((item) => item !== key))
      return
    }
    if (selectedKeys.length >= BOT_SQUAD_MAX_MEMBERS) {
      setError(
        t('bots.squads.maxMembersError', 'A squad can have at most {{max}} bots.', {
          max: BOT_SQUAD_MAX_MEMBERS
        })
      )
      return
    }
    setError(null)
    setSelectedKeys((current) => (current.includes(key) ? current : [...current, key]))
  }

  const handleRadioKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ): void => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (index + 1) % radioValues.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + radioValues.length) % radioValues.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = radioValues.length - 1
    }
    if (nextIndex === null) {
      return
    }
    event.preventDefault()
    setSelectedGroupKey(radioValues[nextIndex] ?? null)
    radioRefs.current[nextIndex]?.focus()
  }

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!validName) {
      return
    }
    if (editing) {
      if (!squads.some((squad) => squad.id === editing.id)) {
        setError(t('bots.squads.missingSquadError', 'This squad no longer exists.'))
        return
      }
      let next = renameBotSquad(squads, editing.id, validName)
      next = updateBotSquadMembers(next, editing.id, selectedKeys)
      next = linkBotSquadGroup(next, editing.id, selectedGroupKey)
      setBotSquads(next)
      onClose()
      return
    }
    if (squads.length >= BOT_SQUAD_MAX_COUNT) {
      setError(
        t('bots.squads.maxCountError', 'You can create up to {{max}} squads.', {
          max: BOT_SQUAD_MAX_COUNT
        })
      )
      return
    }
    const id = `squad-${createNonSecureContextUuid().slice(0, 8)}`
    const next = createBotSquad(squads, {
      id,
      name: validName,
      memberKeys: selectedKeys,
      groupKey: selectedGroupKey
    })
    if (!next.some((squad) => squad.id === id)) {
      setError(
        t('bots.squads.createFailedError', 'Could not create squad. Check the name and limits.')
      )
      return
    }
    setBotSquads(next)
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
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t('bots.squads.editTitle', 'Edit squad')
                : t('bots.squads.createTitle', 'New squad')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'bots.squads.dialogDescription',
                'Group related bots into a collapsible team in the sidebar. Bots keep their own chats and move back to top level if the squad is deleted.'
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="bot-squad-name">{t('bots.squads.nameLabel', 'Squad name')}</Label>
            <Input
              id="bot-squad-name"
              autoFocus
              value={name}
              maxLength={BOT_SQUAD_NAME_MAX_LENGTH}
              placeholder={t('bots.squads.namePlaceholder', 'e.g. VideoStudio Squad')}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
            />
          </div>

          {bots.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Label>
                {t('bots.squads.membersLabel', 'Members ({{count}})', {
                  count: selectedKeys.length
                })}
              </Label>
              <div
                role="group"
                aria-label={t('bots.squads.membersLabel', 'Members ({{count}})', {
                  count: selectedKeys.length
                })}
                className="scrollbar-sleek flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-md border border-border p-1"
              >
                {bots.map((bot) => {
                  const key = botSidebarEntryKey(bot)
                  const checked = selectedSet.has(key)
                  const disabled = !checked && atMemberLimit
                  const otherSquad = squadForBotKey(squads, key)
                  const inOtherSquad =
                    otherSquad && otherSquad.id !== editing?.id ? otherSquad.name : null
                  return (
                    <button
                      key={key}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      disabled={disabled}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors',
                        disabled
                          ? 'cursor-not-allowed opacity-50'
                          : checked
                            ? 'cursor-pointer bg-accent text-accent-foreground'
                            : 'cursor-pointer hover:bg-accent/50'
                      )}
                      onClick={() => toggleBot(key)}
                    >
                      <span
                        className={cn(
                          'flex size-4 shrink-0 items-center justify-center rounded-sm border',
                          checked
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border bg-background'
                        )}
                      >
                        {checked ? <Check className="size-3" /> : null}
                      </span>
                      <BotAvatar bot={bot} className="size-5 rounded text-2xs" />
                      <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                      {inOtherSquad ? (
                        <span className="shrink-0 truncate text-2xs text-muted-foreground">
                          {t('bots.squads.currentlyIn', 'in {{squad}}', { squad: inOtherSquad })}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {groups.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Label>{t('bots.squads.chatLabel', 'Linked Squad Chat (optional)')}</Label>
              <div
                role="radiogroup"
                aria-label={t('bots.squads.chatLabel', 'Linked Squad Chat (optional)')}
                className="scrollbar-sleek flex max-h-32 flex-col gap-0.5 overflow-y-auto rounded-md border border-border p-1"
              >
                <button
                  ref={(node) => {
                    radioRefs.current[0] = node
                  }}
                  type="button"
                  role="radio"
                  tabIndex={activeRadioIndex === 0 ? 0 : -1}
                  aria-checked={selectedGroupKey === null}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors',
                    selectedGroupKey === null
                      ? 'bg-accent text-accent-foreground'
                      : 'hover:bg-accent/50'
                  )}
                  onClick={() => setSelectedGroupKey(null)}
                  onKeyDown={(event) => handleRadioKeyDown(event, 0)}
                >
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {t('bots.squads.noLinkedChat', 'None (keep group chats at top level)')}
                  </span>
                  {selectedGroupKey === null ? <Check className="size-3.5 shrink-0" /> : null}
                </button>
                {groups.map((group, groupIndex) => {
                  const optionIndex = groupIndex + 1
                  const key = botSidebarEntryKey(group)
                  const active = selectedGroupKey === key
                  return (
                    <button
                      key={key}
                      ref={(node) => {
                        radioRefs.current[optionIndex] = node
                      }}
                      type="button"
                      role="radio"
                      tabIndex={activeRadioIndex === optionIndex ? 0 : -1}
                      aria-checked={active}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors',
                        active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                      )}
                      onClick={() => setSelectedGroupKey(key)}
                      onKeyDown={(event) => handleRadioKeyDown(event, optionIndex)}
                    >
                      <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{group.name}</span>
                      {active ? <Check className="size-3.5 shrink-0" /> : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!validName}>
              {editing ? t('bots.squads.save', 'Save') : t('bots.squads.create', 'Create squad')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
