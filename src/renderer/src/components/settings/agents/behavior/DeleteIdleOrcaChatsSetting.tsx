import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatDaysDuration } from '@/i18n/ui-intl-formatters'
import { appStoreActions } from '@/store/actions'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { readHostOwnedSetting } from '../../../../../../shared/settings/host-owned-settings'
import {
  DELETE_IDLE_ORCA_CHATS_DAY_CHOICES,
  DELETE_IDLE_ORCA_CHATS_NEVER
} from '../../../../../../shared/settings/workspace-chat-history-settings'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { readHostSettings } from '../../host-scope/host-settings-read'
import { useHostSetting, useSettingsHostLabel } from '../../host-scope/use-host-setting'
import { getDeleteIdleOrcaChatsSearchEntry } from './delete-agent-history-search'

function formatIdleRetentionDays(
  days: number,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (days === DELETE_IDLE_ORCA_CHATS_NEVER) {
    return t('components.settings.agents.deleteHistoryWithWorkspace.idleOrcaNever', 'Never')
  }
  return formatDaysDuration(days, intlLocale)
}

export function tightensIdleOrcaChatRetention(current: number, next: number): boolean {
  return (
    next > DELETE_IDLE_ORCA_CHATS_NEVER &&
    (current === DELETE_IDLE_ORCA_CHATS_NEVER || next < current)
  )
}

export async function resolveIdleOrcaChatConfirmation(input: {
  environmentId: string | null
  cachedDays: number
  nextDays: number
  readRemoteHostSettings?: typeof readHostSettings
}): Promise<'confirm' | 'apply' | 'unsupported'> {
  if (input.nextDays === DELETE_IDLE_ORCA_CHATS_NEVER) {
    return 'apply'
  }
  if (!input.environmentId) {
    return tightensIdleOrcaChatRetention(input.cachedDays, input.nextDays) ? 'confirm' : 'apply'
  }
  const read = (input.readRemoteHostSettings ?? readHostSettings)(input.environmentId, true)
  try {
    const reply = await read.result
    const liveDays = readHostOwnedSetting(reply.settings, 'deleteIdleOrcaChatsAfterDays')
    if (liveDays === undefined) {
      return 'unsupported'
    }
    return tightensIdleOrcaChatRetention(liveDays, input.nextDays) ? 'confirm' : 'apply'
  } finally {
    read.release()
  }
}

export function DeleteIdleOrcaChatsSetting({
  hostScope,
  settings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const labelId = useId()
  const search = getDeleteIdleOrcaChatsSearchEntry()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const updateFailedMessage = t(
    'components.settings.agents.deleteHistoryWithWorkspace.updateFailed',
    "Couldn't update the setting on {{host}}.",
    { host: hostLabel }
  )
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'deleteIdleOrcaChatsAfterDays',
    localSettings: settings,
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage
  })
  const [pendingDays, setPendingDays] = useState<number | null>(null)
  const [checkingHost, setCheckingHost] = useState(false)
  const selectionCheckRef = useRef(0)
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null

  useEffect(() => {
    selectionCheckRef.current += 1
    setCheckingHost(false)
    setPendingDays(null)
    return () => {
      selectionCheckRef.current += 1
    }
  }, [environmentId])

  if (setting.state === 'unsupported') {
    return null
  }
  const days = setting.state === 'ready' ? setting.value : null
  const options =
    days === null || DELETE_IDLE_ORCA_CHATS_DAY_CHOICES.includes(days)
      ? DELETE_IDLE_ORCA_CHATS_DAY_CHOICES
      : [days, ...DELETE_IDLE_ORCA_CHATS_DAY_CHOICES]
  const pendingDuration = pendingDays !== null ? formatDaysDuration(pendingDays, intlLocale) : ''

  const handleSelectChange = (value: string): void => {
    const next = Number(value)
    if (days === null) {
      return
    }
    const token = ++selectionCheckRef.current
    if (environmentId && next > DELETE_IDLE_ORCA_CHATS_NEVER) {
      setCheckingHost(true)
    }
    void resolveIdleOrcaChatConfirmation({
      environmentId,
      cachedDays: days,
      nextDays: next
    }).then(
      (decision) => {
        if (selectionCheckRef.current !== token) {
          return
        }
        setCheckingHost(false)
        if (decision === 'confirm') {
          setPendingDays(next)
        } else if (decision === 'apply') {
          void update(next)
        }
      },
      (error: unknown) => {
        if (selectionCheckRef.current !== token) {
          return
        }
        setCheckingHost(false)
        toast.error(updateFailedMessage, {
          id: environmentId ? `host-setting:${environmentId}` : undefined,
          description: errorMessage(error)
        })
      }
    )
  }

  return (
    <>
      <SearchableSetting {...search}>
        <SettingsRow
          label={search.title}
          description={search.description}
          labelId={labelId}
          control={
            <Select
              value={days === null ? '' : String(days)}
              disabled={days === null || !hostScope.available || checkingHost}
              onValueChange={handleSelectChange}
            >
              <SelectTrigger size="sm" className="min-w-32" aria-labelledby={labelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((choice) => (
                  <SelectItem key={choice} value={String(choice)}>
                    {formatIdleRetentionDays(choice, t, intlLocale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SearchableSetting>
      <Dialog open={pendingDays !== null} onOpenChange={(open) => !open && setPendingDays(null)}>
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>
              {t(
                'components.settings.agents.deleteHistoryWithWorkspace.idleOrcaConfirmTitle',
                'Delete closed Orca chats idle for {{duration}}?',
                { duration: pendingDuration }
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                'components.settings.agents.deleteHistoryWithWorkspace.idleOrcaConfirmDescription',
                "Orca will permanently delete closed Orca chats that have been idle for more than {{duration}}, including in current workspaces. Open tabs, background chats, and bot Home chats are kept. Deleted chats can't be recovered.",
                { duration: pendingDuration }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDays(null)}>
              {t('components.settings.agents.deleteHistoryWithWorkspace.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const next = pendingDays
                setPendingDays(null)
                if (next !== null) {
                  void update(next)
                }
              }}
            >
              {t('components.settings.agents.deleteHistoryWithWorkspace.turnOn', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
