import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  BotAgentLaunchPicker,
  type BotAgentSetup
} from '@/components/bots/chats/BotAgentLaunchPicker'
import { SettingsInsetGroup } from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { normalizeBotFallbackAgents } from '../../../../../shared/bots/bot-fallback'
import type { Bot, BotAgent, BotFallbackEntry } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

/** Ordered per-bot fallback agents and optional per-entry model override for usage limits. */
export function BotFallbackSettings({
  bot,
  menu,
  worktreeId,
  update
}: {
  bot: Bot
  menu: { model: NewTabAgentMenuModel; choices: readonly BotAgent[] }
  worktreeId: string
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const fallbacks = normalizeBotFallbackAgents(bot.fallbackAgents, bot.agent)
  const availableFallbacks = menu.choices.filter(
    (choice) => choice !== bot.agent && !fallbacks.some((entry) => entry.agent === choice)
  )
  const saveFallbacks = (next: readonly BotFallbackEntry[]) => {
    const normalized = normalizeBotFallbackAgents(next, bot.agent)
    void update({ fallbackAgents: normalized.length > 0 ? normalized : null })
  }
  const updateFallbackLaunch = (
    index: number,
    model: string | undefined,
    effort: string | undefined
  ) => {
    const next = fallbacks.map((entry, entryIndex) =>
      entryIndex === index
        ? { agent: entry.agent, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
        : entry
    )
    saveFallbacks(next)
  }
  const moveFallback = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= fallbacks.length) {
      return
    }
    const next = [...fallbacks]
    const [moved] = next.splice(index, 1)
    if (moved) {
      next.splice(target, 0, moved)
      saveFallbacks(next)
    }
  }
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 text-[13px]">
            <div className="font-medium leading-[18px]">
              {t('settings.bots.fallbackAgents', 'Fallback order')}
            </div>
            <p className="text-xs leading-4 text-muted-foreground">
              {t(
                'settings.bots.fallbackAgentsDescription',
                'When a chat hits a usage limit, Orca automatically continues it on the next agent with quota left.'
              )}
            </p>
          </div>
          {availableFallbacks.length > 0 && fallbacks.length < 10 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="xs" className="shrink-0">
                  <Plus className="size-3.5" />
                  {t('settings.bots.addFallbackAgent', 'Add')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {availableFallbacks.map((candidate) => (
                  <DropdownMenuItem
                    key={candidate}
                    onSelect={() => saveFallbacks([...fallbacks, { agent: candidate }])}
                  >
                    <AgentIcon agent={candidate} className="size-4" />
                    <span>{getAgentLabel(candidate)}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {fallbacks.length > 0 ? (
          <div className="flex flex-col divide-y divide-border rounded-md border border-border">
            {fallbacks.map((entry, index) => (
              <div
                key={entry.agent}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-[13px]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="w-4 shrink-0 text-xs text-muted-foreground">{index + 1}.</span>
                  <div className="min-w-0 flex-1">
                    <BotAgentLaunchPicker
                      model={menu.model}
                      choices={[entry.agent]}
                      value={{
                        agent: entry.agent,
                        ...(entry.model || entry.effort
                          ? {
                              launch: {
                                ...(entry.model ? { model: entry.model } : {}),
                                ...(entry.effort ? { options: { effort: entry.effort } } : {})
                              }
                            }
                          : {})
                      }}
                      worktreeId={worktreeId}
                      withPermission={false}
                      showChatDefaultHint={false}
                      onChange={(setup: BotAgentSetup) =>
                        updateFallbackLaunch(
                          index,
                          setup.launch?.model,
                          setup.launch?.options?.effort
                        )
                      }
                    />
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={index === 0}
                    aria-label={t('settings.bots.moveFallbackUp', 'Move up')}
                    onClick={() => moveFallback(index, -1)}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={index === fallbacks.length - 1}
                    aria-label={t('settings.bots.moveFallbackDown', 'Move down')}
                    onClick={() => moveFallback(index, 1)}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('settings.bots.removeFallbackAgent', 'Remove')}
                    onClick={() =>
                      saveFallbacks(fallbacks.filter((item) => item.agent !== entry.agent))
                    }
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('settings.bots.noFallbackAgents', 'No fallback agents configured.')}
          </p>
        )}
      </div>
    </SettingsInsetGroup>
  )
}
