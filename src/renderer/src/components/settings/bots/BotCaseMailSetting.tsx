import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'

export function BotCaseMailSetting({
  hostId
}: {
  hostId: ExecutionHostId
}): React.JSX.Element | null {
  const t = useTranslate()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let current = true
    void callRuntimeRpc<{ enabled: boolean }>(botHostTarget(hostId), 'bots.caseMail.status').then(
      (result) => {
        if (current) {
          setEnabled(result.enabled)
        }
      },
      () => {
        if (current) {
          setEnabled(null)
        }
      }
    )
    return () => {
      current = false
    }
  }, [hostId])
  if (enabled === null) {
    return null
  }
  return (
    <div className="flex items-center justify-between gap-4">
      <SettingsSubsectionHeader
        title={t('settings.bots.caseMail', 'Case mail')}
        description={t(
          'settings.bots.caseMailDescription',
          'Keep peer bot mail out of Home Chat. Existing Home-bound requests must finish before you enable this.'
        )}
      />
      <Button
        variant="outline"
        disabled={enabled || saving}
        onClick={async () => {
          setSaving(true)
          try {
            const result = await callRuntimeRpc<{ enabled: boolean }>(
              botHostTarget(hostId),
              'bots.caseMail.enable'
            )
            setEnabled(result.enabled)
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error))
          } finally {
            setSaving(false)
          }
        }}
      >
        {enabled
          ? t('settings.bots.caseMailEnabled', 'Enabled')
          : t('settings.bots.caseMailEnable', 'Enable case mail')}
      </Button>
    </div>
  )
}
