// Bot settings: optional per-bot limit on concurrent orchestration workers, with live active count.
import { useContext, useEffect, useState } from 'react'
import { Layers } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotWorkListResult } from '../../../../../shared/bots/bot-work-list'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsControlsOffContext, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

/** While Bot settings are open and visible, keep the active worker count fresh. */
const WORKER_COUNT_POLL_MS = 5_000

function parseLimitDraft(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return null
  }
  if (!/^\d+$/.test(trimmed)) {
    return 'invalid'
  }
  const value = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(value) && value >= 1 ? value : 'invalid'
}

async function saveMaxConcurrentWorkers(
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>,
  maxConcurrentWorkers: number | null
): Promise<void> {
  try {
    await update({ maxConcurrentWorkers })
  } catch {
    // Callers surface RPC save errors through the shared Bot settings update handler.
  }
}

export function BotWorkersSettingsGroup({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const draftKey = `${bot.id}:${bot.maxConcurrentWorkers ?? ''}`
  const [draftState, setDraftState] = useState<{ key: string; value: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [activeWorkers, setActiveWorkers] = useState<number | null>(null)
  const draft = draftState?.key === draftKey ? draftState.value : null

  useEffect(() => {
    if (controlsOff) {
      return
    }
    let cancelled = false
    let inFlight = false
    let queued = false
    const finish = (): void => {
      inFlight = false
      if (!cancelled && queued) {
        queued = false
        refresh()
      }
    }
    const refresh = (): void => {
      if (cancelled) {
        return
      }
      if (inFlight) {
        queued = true
        return
      }
      inFlight = true
      void callRuntimeRpc<BotWorkListResult>(botHostTarget(bot.hostId), 'bots.work.list', {
        botId: bot.id
      })
        .then((result) => {
          if (!cancelled) {
            setActiveWorkers(result.workerConcurrency?.active ?? null)
          }
          finish()
        })
        .catch(() => {
          if (!cancelled) {
            setActiveWorkers(null)
          }
          finish()
        })
    }
    refresh()
    const unsubscribe = onBotsChanged(refresh, bot.hostId, {
      botId: bot.id,
      kinds: ['workers', 'bot']
    })
    const stopPolling = installWindowVisibilityInterval({
      run: refresh,
      intervalMs: WORKER_COUNT_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      cancelled = true
      unsubscribe()
      stopPolling()
    }
  }, [bot.hostId, bot.id, bot.maxConcurrentWorkers, controlsOff])

  const configured = bot.maxConcurrentWorkers ?? null
  const currentText = configured === null ? '' : String(configured)
  const inputValue = draft ?? currentText

  const commit = async (): Promise<void> => {
    if (draft === null || busy || controlsOff) {
      return
    }
    const parsed = parseLimitDraft(draft)
    if (parsed === 'invalid' || parsed === configured) {
      setDraftState(null)
      return
    }
    setBusy(true)
    await saveMaxConcurrentWorkers(update, parsed)
    setBusy(false)
    setDraftState(null)
  }

  const detail =
    activeWorkers === null
      ? undefined
      : configured !== null
        ? t('bots.settingsView.workers.activeWithLimit', '{{active}} of {{limit}} active', {
            active: activeWorkers,
            limit: configured
          })
        : t('bots.settingsView.workers.activeUnlimited', '{{active}} active · Unlimited', {
            active: activeWorkers
          })

  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.workers.title', 'Workers')}
      foot={t(
        'bots.settingsView.workers.foot',
        'Counts pending starts, running workers, and kept-open workers across all chats, projects, and Runs. Leave blank for no limit.'
      )}
    >
      <SettingsInsetRow
        icon={<Layers />}
        title={t('bots.settingsView.workers.maxConcurrent', 'Max concurrent workers')}
        detail={detail}
        end={
          <Input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            disabled={controlsOff || busy}
            aria-label={t('bots.settingsView.workers.maxConcurrent', 'Max concurrent workers')}
            placeholder={t('bots.settingsView.workers.unlimited', 'Unlimited')}
            value={inputValue}
            onChange={(event) => {
              const raw = event.target.value
              if (raw === '' || /^\d+$/.test(raw)) {
                setDraftState({ key: draftKey, value: raw })
              }
            }}
            onBlur={() => void commit()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void commit()
              }
              if (event.key === 'Escape') {
                setDraftState(null)
              }
            }}
            className="w-24"
          />
        }
      />
    </SettingsInsetGroup>
  )
}
