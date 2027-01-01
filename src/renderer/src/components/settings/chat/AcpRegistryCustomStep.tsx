import { useContext, useEffect, useState } from 'react'
import { BotAppStepHeader } from '@/components/bots/apps/BotAppStepParts'
import { DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { CustomAcpAgentForm } from './CustomAcpAgentDialog'
import { CustomAgentDirtyContext } from './CustomAgentFormParts'
import { CustomCliAgentForm } from './CustomCliAgentDialog'

export function AcpRegistryCustomStep({
  mode,
  allCustomIds,
  target,
  acpAtLimit,
  cliAtLimit,
  onModeChange,
  onSaveAgent,
  onSaveCliAgent,
  onBack,
  onClose
}: {
  mode: 'acp' | 'cli'
  allCustomIds: readonly string[]
  target: RuntimeClientTarget
  acpAtLimit: boolean
  cliAtLimit: boolean
  onModeChange: (mode: 'acp' | 'cli') => void
  onSaveAgent: (agent: CustomAcpAgentConfig) => Promise<void> | void
  onSaveCliAgent?: (agent: CustomCliAgentConfig) => Promise<void> | void
  onBack: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // A finished save closes the dialog, so its form stays shown until then.
  const [savingMode, setSavingMode] = useState<'acp' | 'cli' | null>(null)
  const saving = savingMode !== null
  const availableMode =
    mode === 'cli' && onSaveCliAgent && !cliAtLimit
      ? 'cli'
      : acpAtLimit && onSaveCliAgent && !cliAtLimit
        ? 'cli'
        : 'acp'
  const activeMode = savingMode ?? availableMode
  const holdModeWhileSaving = async (
    savedMode: 'acp' | 'cli',
    save: () => Promise<void> | void
  ): Promise<void> => {
    setSavingMode(savedMode)
    try {
      await save()
    } finally {
      setSavingMode(null)
    }
  }

  // Both forms stay mounted, so what either holds counts as unsaved.
  const onDirtyChange = useContext(CustomAgentDirtyContext)
  const [acpDirty, setAcpDirty] = useState(false)
  const [cliDirty, setCliDirty] = useState(false)
  useEffect(() => {
    onDirtyChange?.(acpDirty || cliDirty)
    return () => onDirtyChange?.(false)
  }, [acpDirty, cliDirty, onDirtyChange])

  const heading = onSaveCliAgent
    ? t('settings.chat.acpRegistry.customHeading', 'Add custom agent')
    : t('settings.chat.customAcp.addTitle', 'Add custom ACP agent')
  const description =
    activeMode === 'cli'
      ? t(
          'settings.chat.customCli.dialogDescription',
          'Launch any terminal agent CLI or alternate profile from Orca’s new-tab menu with optional status hooks.'
        )
      : t(
          'settings.chat.customAcp.dialogDescription',
          'Connect any stdio Agent Client Protocol (ACP) server to Orca Chat UI.'
        )

  return (
    <div className="scrollbar-sleek max-h-[calc(100vh-4rem)] overflow-y-auto">
      <BotAppStepHeader onBack={onBack} onClose={onClose} />
      <div className="space-y-3 border-b border-border/70 px-6 pt-1 pb-4">
        <div className="space-y-1">
          <DialogTitle>{heading}</DialogTitle>
          <p className="text-[13px] leading-snug text-muted-foreground">{description}</p>
        </div>
        {onSaveCliAgent ? (
          <div
            role="tablist"
            aria-label={t('settings.chat.acpRegistry.modeLabel', 'Agent type')}
            className="grid w-full grid-cols-2 rounded-lg border border-border bg-background/50 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'acp'}
              disabled={acpAtLimit || saving}
              onClick={() => onModeChange('acp')}
              className={cn(
                'flex h-8 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45',
                activeMode === 'acp'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('settings.chat.acpRegistry.modeAcp', 'Chat UI (ACP)')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'cli'}
              disabled={cliAtLimit || saving}
              onClick={() => onModeChange('cli')}
              className={cn(
                'flex h-8 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45',
                activeMode === 'cli'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t('settings.chat.acpRegistry.modeCli', 'Terminal (CLI)')}
            </button>
          </div>
        ) : null}
      </div>
      {onSaveCliAgent ? (
        <div hidden={activeMode !== 'cli'}>
          <CustomAgentDirtyContext.Provider value={setCliDirty}>
            <CustomCliAgentForm
              existingIds={allCustomIds}
              target={target}
              onSave={(agent) => holdModeWhileSaving('cli', () => onSaveCliAgent(agent))}
              onClose={onClose}
              onCancel={onBack}
              embedded
            />
          </CustomAgentDirtyContext.Provider>
        </div>
      ) : null}
      <div hidden={activeMode !== 'acp'}>
        <CustomAgentDirtyContext.Provider value={setAcpDirty}>
          <CustomAcpAgentForm
            existingIds={allCustomIds}
            target={target}
            onSave={(agent) => holdModeWhileSaving('acp', () => onSaveAgent(agent))}
            onClose={onClose}
            onCancel={onBack}
            embedded
          />
        </CustomAgentDirtyContext.Provider>
      </div>
    </div>
  )
}
