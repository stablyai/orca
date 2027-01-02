// Searchable Feishu/Lark group picker popover for adding a group main-chat regex trigger.
import React, { useEffect, useState } from 'react'
import { Loader2, Users } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { larkMembersOf, type Bot, type BotLarkApp } from '#shared/bot-types'
import type { ConnectorLarkGroup } from '#shared/connector-bot-lark-contract'

type PickerState =
  | { kind: 'loading' }
  | { kind: 'ready'; groups: ConnectorLarkGroup[] }
  | { kind: 'error' }

const CHAT_ID_PATTERN = /^oc_[A-Za-z0-9_-]{4,125}$/

export function LarkGroupRegexGroupPicker(props: {
  bot: Bot
  app: BotLarkApp
  service: string
  configuredChatIds: ReadonlySet<string>
  onPick: (group: { chatId: string; chatName?: string }) => void
}): React.JSX.Element {
  const { bot, app, service, configuredChatIds, onPick } = props
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [state, setState] = useState<PickerState>({ kind: 'loading' })

  useEffect(() => {
    let cancelled = false
    setState({ kind: 'loading' })
    const listedFallback: ConnectorLarkGroup[] = larkMembersOf(bot.members, app.appId)
      .filter((member) => member.kind === 'group')
      .map((member) => ({ chatId: member.id, name: member.name || member.id }))

    void botLarkCalls(bot.hostId)
      .people({ appId: app.appId, query: query.trim() })
      .then((res) => {
        if (cancelled) {
          return
        }
        if (!res.ok) {
          setState(
            listedFallback.length > 0
              ? { kind: 'ready', groups: listedFallback }
              : { kind: 'error' }
          )
          return
        }
        const byId = new Map<string, ConnectorLarkGroup>()
        for (const group of res.value.groups ?? []) {
          byId.set(group.chatId, group)
        }
        const needle = query.trim().toLowerCase()
        for (const group of listedFallback) {
          if (
            !byId.has(group.chatId) &&
            (!needle ||
              group.name.toLowerCase().includes(needle) ||
              group.chatId.toLowerCase().includes(needle))
          ) {
            byId.set(group.chatId, group)
          }
        }
        setState({ kind: 'ready', groups: [...byId.values()] })
      })
      .catch(() => {
        if (!cancelled) {
          setState(
            listedFallback.length > 0
              ? { kind: 'ready', groups: listedFallback }
              : { kind: 'error' }
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [app.appId, bot.hostId, bot.members, query])

  const trimmed = query.trim()
  const groups = state.kind === 'ready' ? state.groups : []
  const manualChatId =
    CHAT_ID_PATTERN.test(trimmed) && !groups.some((group) => group.chatId === trimmed)
      ? trimmed
      : null

  return (
    <div className="flex flex-col gap-2">
      <Input
        autoFocus
        density="compact"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t(
          'bots.lark.regexTriggers.searchGroups',
          'Search {{service}} groups or paste oc_… chat ID',
          { service }
        )}
      />
      <div className="scrollbar-sleek max-h-56 overflow-y-auto">
        {state.kind === 'loading' ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t('bots.lark.regexTriggers.loadingGroups', 'Loading groups…')}</span>
          </div>
        ) : state.kind === 'error' && !manualChatId ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {t(
              'bots.lark.regexTriggers.loadGroupsFailed',
              'Could not load groups from {{service}}. Paste a group chat ID (oc_…) instead.',
              { service }
            )}
          </p>
        ) : groups.length === 0 && !manualChatId ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {t(
              'bots.lark.regexTriggers.noGroupsFound',
              'No joined groups found. Add {{name}} to a group first, or paste an oc_… chat ID.',
              { name: bot.name }
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {groups.map((group) => {
              const existing = configuredChatIds.has(group.chatId)
              return (
                <button
                  key={group.chatId}
                  type="button"
                  onClick={() => onPick({ chatId: group.chatId, chatName: group.name })}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none hover:bg-accent focus-visible:bg-accent"
                >
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                  >
                    <Users className="size-3" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{group.name}</span>
                    {group.nameShared || group.name !== group.chatId ? (
                      <span className="block truncate font-mono text-2xs text-muted-foreground">
                        {group.chatId}
                      </span>
                    ) : null}
                  </span>
                  {existing ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {t('bots.lark.regexTriggers.editExisting', 'Edit')}
                    </span>
                  ) : null}
                </button>
              )
            })}
            {manualChatId ? (
              <button
                type="button"
                onClick={() => onPick({ chatId: manualChatId })}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <span
                  aria-hidden
                  className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                >
                  <Users className="size-3" />
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                  {t('bots.lark.regexTriggers.useChatId', 'Use chat ID {{chatId}}', {
                    chatId: manualChatId
                  })}
                </span>
              </button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
