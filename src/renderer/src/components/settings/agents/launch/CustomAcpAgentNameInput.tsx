import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Input } from '../../../ui/input'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: Pick<GlobalSettings, 'customAcpAgentName' | 'customAcpAgentReportedName'>
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

/** The Custom ACP agent's name; empty uses the name the agent reports. */
export function CustomAcpAgentNameInput({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const saved = settings.customAcpAgentName ?? ''
  // Null until the user types, so a newer saved name shows and an untouched field never writes.
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const commit = (): void => {
    const name = draft?.trim()
    setDraft(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    if (name !== undefined && name !== saved) {
      // A failed save keeps the typed name in the field and says why.
      void Promise.resolve(updateSettings({ customAcpAgentName: name || undefined })).catch(
        (error: unknown) => {
          setDraft(name)
          toast.error(t('settings.agents.customAcpNameFailed', "Couldn't save the name"), {
            description: error instanceof Error ? error.message : String(error)
          })
        }
      )
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-xs text-muted-foreground">
        {t('settings.agents.customAcpName', 'Name')}
      </label>
      <Input
        id={inputId}
        value={draft ?? saved}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
          if (e.key === 'Escape') {
            cancelled.current = true
            e.currentTarget.blur()
          }
        }}
        placeholder={
          settings.customAcpAgentReportedName ??
          t('auto.lib.agent.catalog.custom_acp_label', 'Custom ACP agent')
        }
        spellCheck={false}
        className="h-7"
      />
    </div>
  )
}
