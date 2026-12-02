import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { useCnbLabels } from '@/components/task-page/cnb/cnb-task-labels'
import { INTEGRATION_SETTING_TARGET_IDS } from '@/components/settings/integrations/integrations-search'

export function CnbConnectorLink() {
  const label = useCnbLabels()
  function open() {
    const state = useAppStore.getState()
    state.openSettingsTarget({
      pane: 'integrations',
      repoId: null,
      sectionId: INTEGRATION_SETTING_TARGET_IDS.cnb
    })
    state.openSettingsPage()
  }
  return (
    <Button size="xs" variant="outline" onClick={open}>
      {label('configure')}
    </Button>
  )
}

export function isCnbAccessError(error?: string) {
  return /\b(?:401|403)\b/.test(error ?? '')
}
