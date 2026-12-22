import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import {
  agentCliPolicy,
  agentCliUpdateSettingsForMode,
  type AgentCliUpdateMode
} from '../../../../shared/updater/agent-cli-update-mode'
import {
  readAgentCliUpdateCardMemory,
  writeAgentCliUpdateCardMemory
} from './agent-cli-update-card-offer'

let claimFailed = false

export function AgentCliAutoUpdateOptInCard({
  offerKey,
  onClaim,
  onFinish
}: {
  offerKey: string
  onClaim: (key: string) => void
  onFinish: () => void
}) {
  const t = useTranslate()
  const [saveState, setSaveState] = useState<'pending' | 'idle' | 'saving' | 'failed'>('pending')
  const saving = saveState === 'saving'
  const claim = useRef<Promise<{ claimed: boolean }> | null>(null)
  useEffect(() => {
    let active = true
    onClaim(offerKey)
    const request = () => {
      if (agentCliPolicy(useAppStore.getState().orcaProfileAuthStatus) !== 'member') {
        onFinish()
        return
      }
      if (!document.hasFocus() || document.visibilityState === 'hidden') {
        return
      }
      window.removeEventListener('focus', request)
      if (
        !claim.current &&
        (claimFailed || useAppStore.getState().settings?.agentCliAutoUpdatePromptSeen)
      ) {
        onFinish()
        return
      }
      // The host broadcasts seen before the winning invocation resolves.
      if (!claim.current) {
        claim.current = window.api.agentCliAutoUpdate.claimPrompt()
      }
      void claim.current
        .then(({ claimed }) => {
          if (!active) {
            return
          }
          if (
            !claimed ||
            agentCliPolicy(useAppStore.getState().orcaProfileAuthStatus) !== 'member'
          ) {
            onFinish()
            return
          }
          writeAgentCliUpdateCardMemory({ closedAt: Date.now(), seen: [offerKey] })
          setSaveState('idle')
        })
        .catch(() => {
          claimFailed = true
          if (active) {
            onFinish()
          }
        })
    }
    const sync = (event: StorageEvent) => {
      if (
        event.key === 'orca.agentCliUpdateCard.v1' &&
        readAgentCliUpdateCardMemory().seen.includes(offerKey)
      ) {
        onFinish()
      }
    }
    window.addEventListener('storage', sync)
    window.addEventListener('focus', request)
    request()
    return () => {
      active = false
      window.removeEventListener('storage', sync)
      window.removeEventListener('focus', request)
    }
  }, [offerKey, onFinish, onClaim])
  if (saveState === 'pending') {
    return null
  }
  async function save(mode: AgentCliUpdateMode) {
    if (agentCliPolicy(useAppStore.getState().orcaProfileAuthStatus) !== 'member') {
      onFinish()
      return
    }
    setSaveState('saving')
    try {
      await appStoreActions.updateSettingsOrThrow(agentCliUpdateSettingsForMode(mode))
      onFinish()
    } catch {
      setSaveState('failed')
    }
  }
  const title = t('agentCliUpdate.invite', 'Auto-update agent CLIs?')
  return (
    <Card
      size="notice"
      role="complementary"
      aria-label={title}
      className="relative"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving) {
          event.preventDefault()
          onFinish()
        }
      }}
    >
      <NoticeCloseButton
        label={t('agentCliUpdate.toastClose', 'Close')}
        onClick={onFinish}
        disabled={saving}
      />
      <div className="overflow-hidden rounded-[inherit] p-4">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-1 text-xs text-[var(--notice-description)]">
          {t(
            'settings.agents.cliUpdateCheck.description',
            'Auto-update native Claude Code installs on macOS and Linux; update other CLIs manually'
          )}
        </p>
        {saveState === 'failed' ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.')}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" disabled={saving} onClick={() => save('auto')}>
            {t('agentCliUpdate.auto', 'Auto-update')}
          </Button>
          <Button size="sm" variant="secondary" disabled={saving} onClick={() => save('remind')}>
            {t('agentCliUpdate.keep', 'Keep reminders')}
          </Button>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => save('off')}>
            {t('settings.automaticUpdates.modeOff', 'Off')}
          </Button>
        </div>
      </div>
    </Card>
  )
}
