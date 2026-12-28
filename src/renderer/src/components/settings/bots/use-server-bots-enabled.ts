import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isBotsEnabled } from '../../../../../shared/bots-switch'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../../../shared/errors/error-message'

type SettingsAnswer = { settings: Partial<GlobalSettings>; botsBlockedByTeam?: boolean }

/**
 * A bot host's own "Enable bots", which every device and phone paired to it follows; null until
 * read, and `unreadable` once the host failed to answer. Turning it changes that host's setting.
 * `lookAroundDefault` is null too on a host from before that setting, which would refuse a change.
 */
export function useServerBotsEnabled(
  hostId: ExecutionHostId,
  hostName: string
): {
  enabled: boolean | null
  unreadable: boolean
  blocked: boolean
  set: (enabled: boolean) => Promise<void>
  lookAroundDefault: boolean | null
  setLookAroundDefault: (on: boolean) => Promise<void>
} {
  const t = useTranslate()
  // A null answer means the host failed to answer before any read succeeded.
  const [read, setRead] = useState<{
    hostId: ExecutionHostId
    answer: SettingsAnswer | null
  } | null>(null)
  const answer = read?.hostId === hostId ? read.answer : null
  const unreadable = read?.hostId === hostId && read.answer === null
  const blocked = answer?.botsBlockedByTeam === true
  useEffect(() => {
    let current = true
    let requestId = 0
    const refresh = (): void => {
      const id = requestId + 1
      requestId = id
      void callRuntimeRpc<SettingsAnswer>(botHostTarget(hostId), 'settings.get').then(
        (latest) => {
          if (current && id === requestId) {
            setRead({ hostId, answer: latest })
          }
        },
        () => {
          if (current && id === requestId) {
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
  const save = async (
    updates: Pick<GlobalSettings, 'botsEnabled' | 'botLookAroundDefault'>
  ): Promise<void> => {
    if (blocked) {
      return
    }
    try {
      const updated = await callRuntimeRpc<SettingsAnswer>(
        botHostTarget(hostId),
        'settings.update',
        updates
      )
      // An update's answer leaves out the bot settings it didn't change.
      setRead((prev) => ({
        hostId,
        answer: {
          ...updated,
          settings: {
            ...(prev?.hostId === hostId ? prev.answer?.settings : undefined),
            ...updated.settings
          }
        }
      }))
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
  return {
    enabled: answer ? !blocked && isBotsEnabled(answer.settings) : null,
    unreadable,
    blocked,
    set: (enabled) => save({ botsEnabled: enabled }),
    lookAroundDefault: answer?.settings.botLookAroundDefault ?? null,
    setLookAroundDefault: (on) => save({ botLookAroundDefault: on })
  }
}
