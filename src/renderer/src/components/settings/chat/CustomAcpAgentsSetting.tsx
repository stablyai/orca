import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { AcpRegistryAgentDialog } from './AcpRegistryAgentDialog'
import { CustomAcpAgentDialog } from './CustomAcpAgentDialog'
import { CustomAcpAgentsRows } from './CustomAcpAgentsRows'
import { useCustomAcpAgentsController } from './use-custom-acp-agents'

type CustomAcpAgentsSettingProps = {
  id?: string
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
  catalogOpen?: boolean
  onCatalogOpenChange?: (open: boolean) => void
}

export function CustomAcpAgentsSetting({
  id,
  settings,
  updateSettings,
  hostScope,
  catalogOpen: controlledCatalogOpen,
  onCatalogOpenChange
}: CustomAcpAgentsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const controller = useCustomAcpAgentsController({
    settings,
    updateSettings:
      updateSettings === appStoreActions.updateSettings
        ? appStoreActions.updateSettingsOrThrow
        : updateSettings,
    hostScope
  })
  const [uncontrolledCatalogOpen, setUncontrolledCatalogOpen] = useState(false)
  const catalogOpen = controlledCatalogOpen ?? uncontrolledCatalogOpen
  const setCatalogOpen = onCatalogOpenChange ?? setUncontrolledCatalogOpen
  const [editing, setEditing] = useState<CustomAcpAgentConfig | null>(null)

  const headerAction =
    controller.setting.state === 'ready' ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={controller.atLimit}
        onClick={() => setCatalogOpen(true)}
      >
        <Plus className="size-3.5" />
        {t('settings.chat.customAcp.addButton', 'Add agent')}
      </Button>
    ) : null

  return (
    <>
      <SettingsGroup
        id={id}
        title={t('settings.chat.customAcp.title', 'Custom ACP agents')}
        description={t(
          'settings.chat.customAcp.description',
          'Add agents from the Official ACP Registry or define your own stdio ACP connectors for Chat UI.'
        )}
        action={headerAction}
      >
        <CustomAcpAgentsRows controller={controller} onEdit={setEditing} />
      </SettingsGroup>

      <AcpRegistryAgentDialog
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        target={controller.target}
        hostLabel={controller.hostLabel}
        configuredAgents={controller.agents}
        acpAtLimit={controller.atLimit}
        onSaveAgent={controller.saveAgent}
        onManageAgent={setEditing}
      />

      <CustomAcpAgentDialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) {
            setEditing(null)
          }
        }}
        initial={editing}
        existingIds={controller.agents.map((item) => item.id)}
        target={controller.target}
        onSave={(saved) => controller.saveAgent(saved, editing)}
      />
    </>
  )
}
