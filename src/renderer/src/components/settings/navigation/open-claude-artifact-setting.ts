import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function openClaudeArtifactSetting(host: RuntimeClientTarget): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'chat',
    repoId: null,
    hostScope: host,
    sectionId: 'chat-claude-artifact-tool'
  })
  openSettingsPage()
}
