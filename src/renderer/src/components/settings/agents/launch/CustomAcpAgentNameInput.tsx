import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Input } from '../../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'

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
  const cancelled = useRef(false)
  // Bumped by each edit or cancel, so a late failure never restores text over a newer one.
  const edits = useRef(0)
  // The name a save in flight will publish, so an edit back to the old name still saves after it.
  const pending = useRef<string | null>(null)
  const commit = (): void => {
    const name = draft?.trim()
    setDraft(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    const saving = edits.current
    if (name !== undefined && name !== (pending.current ?? saved)) {
      // The rejecting writer, so a failed save keeps the typed name in the field and says why.
      const save = useAppStore.getState().updateSettingsOrThrow
      pending.current = name
      void save({ customAcpAgentName: name || undefined })
        .catch((error: unknown) => {
          if (edits.current === saving) {
            setDraft(name)
          }
          toast.error(t('settings.agents.customAcpNameFailed', "Couldn't save the name"), {
            description: error instanceof Error ? error.message : String(error)
          })
        })
        .finally(() => {
          if (pending.current === name) {
            pending.current = null
          }
        })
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
        onChange={(e) => {
          edits.current += 1
          setDraft(e.target.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
          if (e.key === 'Escape') {
            edits.current += 1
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
