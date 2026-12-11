import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Input } from '../../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { CustomAcpAgentNameSaves } from './custom-acp-agent-name-saves'

type Props = {
  settings: Pick<GlobalSettings, 'customAcpAgentName' | 'customAcpAgentReportedName'>
}

/** The Custom ACP agent's name; empty uses the name the agent reports. */
export function CustomAcpAgentNameInput({ settings }: Props): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const saved = settings.customAcpAgentName ?? ''
  // Null until the user types, so a newer saved name shows and an untouched field never writes.
  const [draft, setDraft] = useState<string | null>(null)
  // The name whose save is in flight, shown until the save settles.
  const [submitted, setSubmitted] = useState<string | null>(null)
  const cancelled = useRef(false)
  const saves = useRef<CustomAcpAgentNameSaves | null>(null)
  // The rejecting writer, so a failed save keeps the typed name in the field and says why.
  if (saves.current === null) {
    saves.current = new CustomAcpAgentNameSaves({
      save: (name) =>
        useAppStore.getState().updateSettingsOrThrow({ customAcpAgentName: name || undefined }),
      show: setSubmitted,
      restore: setDraft,
      failed: (error) =>
        toast.error(t('settings.agents.customAcpNameFailed', "Couldn't save the name"), {
          description: error instanceof Error ? error.message : String(error)
        })
    })
  }
  const commit = (): void => {
    const name = draft?.trim()
    setDraft(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    saves.current?.commit(name, saved)
  }
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-xs text-muted-foreground">
        {t('settings.agents.customAcpName', 'Name')}
      </label>
      <Input
        id={inputId}
        value={draft ?? submitted ?? saved}
        onChange={(e) => {
          saves.current?.edited()
          setDraft(e.target.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
          if (e.key === 'Escape') {
            saves.current?.edited()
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
