import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isBotsEnabled } from '../../../../../shared/bots-switch'
import type { BotsGlobalSettings } from '#shared/bots-global-settings'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../../../shared/errors/error-message'

type SettingsAnswer = { settings: Partial<GlobalSettings>; botsBlockedByTeam?: boolean }

/**
 * A bot host's own "Enable bots", which every device and phone paired to it follows; null until
 * read, and `unreadable` once the host failed to answer. `change` writes that host's bot settings.
 */
export function useServerBotsEnabled(
  hostId: ExecutionHostId,
  hostName: string
): {
  enabled: boolean | null
  unreadable: boolean
  blocked: boolean
  /** That host's settings as last read; null until then. */
  settings: Partial<GlobalSettings> | null
  change: (updates: BotsGlobalSettings) => Promise<void>
} {
  const t = useTranslate()
  // A null answer means the host failed to answer before any read succeeded.
  const [read, setRead] = useState<{
    hostId: ExecutionHostId
    answer: SettingsAnswer | null
  } | null>(null)
  // An answer older than the one shown is dropped, so two quick changes never swap back. One waiting
  // for a newer request is not: that request may fail.
  const latestRequest = useRef(0)
  const shownRequest = useRef(0)
  const answer = read?.hostId === hostId ? read.answer : null
  const unreadable = read?.hostId === hostId && read.answer === null
  const blocked = answer?.botsBlockedByTeam === true
  useEffect(() => {
    let current = true
    const refresh = (): void => {
      const id = ++latestRequest.current
      void callRuntimeRpc<SettingsAnswer>(botHostTarget(hostId), 'settings.get').then(
        (latest) => {
          if (current && id > shownRequest.current) {
            shownRequest.current = id
            setRead({ hostId, answer: latest })
          }
        },
        () => {
          if (current && id === latestRequest.current) {
            setRead((prev) =>
              prev?.hostId === hostId && prev.answer ? prev : { hostId, answer: null }
            )
          }
        }
      )
    }
    const unsubscribe = onBotsChanged(refresh, hostId, { kinds: ['settings'] })
    refresh()
    return () => {
      current = false
      unsubscribe()
    }
  }, [hostId])
  return {
    enabled: answer ? !blocked && isBotsEnabled(answer.settings) : null,
    unreadable,
    blocked,
    settings: answer?.settings ?? null,
    change: async (updates) => {
      if (blocked) {
        return
      }
      const id = ++latestRequest.current
      try {
        const updated = await callRuntimeRpc<SettingsAnswer>(
          botHostTarget(hostId),
          'settings.update',
          updates
        )
        if (id > shownRequest.current) {
          shownRequest.current = id
          setRead({ hostId, answer: updated })
        }
        await refreshBotHost(hostId)
      } catch (error) {
        toast.error(
          t('settings.bots.serverEnableFailed', 'Couldn’t change bots on {{host}}.', {
            host: hostName
          }),
          { description: errorMessage(error) }
        )
      }
    }
  }
}
