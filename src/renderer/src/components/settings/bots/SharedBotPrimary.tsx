import { useState } from 'react'
import { BOT_AGENTS, isBuiltInBotAgent } from '#shared/bots/core/bot-agents'
import type { Bot } from '#shared/bot-types'
import type { FallbackAgentEntry } from '#shared/bots/fallback/fallback-agent-entries'
import {
  primaryChanges,
  sharedPrimaryEdit,
  sharedPrimaryFollowers
} from '#shared/bots/settings/bot-shared-primary'
import { errorMessage } from '#shared/errors/error-message'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget, callBotRpc } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { FallbackEntryChoices } from '../fallback-agents/FallbackEntryChoices'
import { botSettingsModelLabel } from './bot-settings-model-label'

type AgentLabel = (agent: string) => string

export function primarySummary(bot: Pick<Bot, 'agent' | 'launch'>, label: AgentLabel) {
  return [
    label(bot.agent),
    botSettingsModelLabel(bot.agent, undefined, bot.launch?.model)?.label,
    bot.launch?.options?.effort
  ]
    .filter(Boolean)
    .join(' · ')
}

export function SharedBotPrimary({
  bots: all,
  label
}: {
  bots: readonly Bot[]
  label: AgentLabel
}) {
  const bots = all.filter((bot) => !bot.deleting)
  const t = useTranslate()
  const [notice, setNotice] = useState('')
  const [snapshot, setSnapshot] = useState<readonly Bot[] | null>(null)
  if (!bots.length) {
    return null
  }
  const shared = bots.find((b) => b.beforeSharedPrimary)
  return (
    <div className="space-y-2 pb-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium">
            {t('settings.bots.sharedPrimary', 'Shared model')}
          </h4>
          <p className="text-settings-detail text-muted-foreground">
            {shared
              ? primarySummary(shared, label)
              : t('settings.bots.sharedIntro', 'Choose a model for several bots on this computer.')}
          </p>
        </div>
        {!snapshot && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNotice('')
              setSnapshot(bots)
            }}
          >
            {t('settings.bots.sharedChoose', 'Choose bots')}
          </Button>
        )}
      </div>
      {notice && (
        <p role="alert" className="whitespace-pre-line text-settings-detail">
          {notice}
        </p>
      )}
      {snapshot && (
        <PrimaryEditor
          bots={snapshot}
          label={label}
          close={(message) => {
            setNotice(message ?? '')
            setSnapshot(null)
          }}
        />
      )}
    </div>
  )
}

function PrimaryEditor({
  bots,
  label,
  close
}: {
  bots: readonly Bot[]
  label: AgentLabel
  close: (message?: string) => void
}) {
  const t = useTranslate()
  const first = bots.find((b) => b.beforeSharedPrimary) ?? bots[0]!
  const [choice, setChoice] = useState<FallbackAgentEntry>(() => ({
    agent: isBuiltInBotAgent(first.agent) ? first.agent : BOT_AGENTS[0],
    model: first.launch?.model,
    effort: first.launch?.options?.effort
  }))
  const [selected, setSelected] = useState(() => sharedPrimaryFollowers(bots))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const setup = selected.size
    ? {
        agent: choice.agent,
        launch: {
          model: choice.model,
          ...(choice.effort ? { options: { effort: choice.effort } } : {})
        }
      }
    : null
  const edit = sharedPrimaryEdit(bots, setup, selected)
  const changes = new Map(
    (primaryChanges(bots, edit) ?? []).map((change) => [change.bot.id, change])
  )
  async function save() {
    setSaving(true)
    setError('')
    try {
      const { unsynced = [] } = await callBotRpc(first, 'bots.setSharedPrimary', edit, {
        timeoutMs: 120000
      })
      const reasons = {
        failed: t(
          'settings.bots.sharedSavedFailed',
          'Saved. Existing chats could not finish syncing.'
        ),
        host_unavailable: t(
          'settings.bots.sharedSavedOffline',
          'Saved. Existing chats did not sync because the chat host was unavailable.'
        ),
        superseded: t('settings.bots.sharedSuperseded', 'A newer choice replaced this one.')
      }
      const messages = unsynced.map(({ name, reason }) => `${name}: ${reasons[reason]}`)
      try {
        await refreshBotHost(first.hostId)
      } catch {
        messages.push(
          t('settings.bots.sharedRefresh', 'Saved. Reopen settings to refresh the list.')
        )
      }
      close(messages.join('\n'))
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'settings.bots.sharedHint',
          'Checked bots follow this model starting next turn. Uncheck a bot to restore its previous choice. Set backups in Agents → Fallback agents.'
        )}{' '}
        {t(
          'settings.bots.sharedProviderWarning',
          'Switching providers during a model change or fallback may send messages and context to another provider.'
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={choice.agent}
          disabled={saving}
          onValueChange={(agent) => {
            if (isBuiltInBotAgent(agent)) {
              setChoice({ agent })
            }
          }}
        >
          <SelectTrigger size="xs" aria-label={t('settings.bots.agent', 'Agent')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BOT_AGENTS.map((agent) => (
              <SelectItem key={agent} value={agent}>
                {label(agent)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FallbackEntryChoices
          key={choice.agent}
          list={[choice]}
          index={0}
          disabled={saving}
          agentName={label(choice.agent)}
          catalogTarget={botHostTarget(first.hostId)}
          onModel={(model) => setChoice({ agent: choice.agent, model })}
          onEffort={(effort) => setChoice({ ...choice, effort })}
        />
      </div>
      <div className="space-y-2 text-sm">
        <label className="flex items-center gap-2 font-medium">
          <Checkbox
            disabled={saving}
            checked={selected.size === bots.length ? true : selected.size ? 'indeterminate' : false}
            onCheckedChange={(value) => setSelected(new Set(value ? bots.map((b) => b.id) : []))}
          />
          {t('settings.bots.sharedAll', 'All bots')}
        </label>
        {bots.map((bot) => {
          const change = changes.get(bot.id)
          return (
            <label key={bot.id} className="flex items-center gap-2">
              <Checkbox
                disabled={saving}
                checked={selected.has(bot.id)}
                onCheckedChange={(value) => {
                  const next = new Set(selected)
                  if (value) {
                    next.add(bot.id)
                  } else {
                    next.delete(bot.id)
                  }
                  setSelected(next)
                }}
              />
              <span className="min-w-0 break-words">{bot.name}</span>
              <span className="ml-auto text-right text-xs text-muted-foreground">
                {primarySummary(bot, label)}
                {change && (!change.follow || choice.model) && (
                  <> → {primarySummary(change.setup, label)}</>
                )}
              </span>
            </label>
          )
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => close()}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button
          size="sm"
          disabled={saving || !changes.size || Boolean(selected.size && !choice.model)}
          onClick={() => void save()}
        >
          {selected.size
            ? t('settings.bots.sharedApply', 'Apply changes')
            : t('settings.bots.sharedRestore', 'Restore previous models')}
        </Button>
      </div>
    </div>
  )
}
