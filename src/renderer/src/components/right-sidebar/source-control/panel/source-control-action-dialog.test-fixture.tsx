import { EVERY_AGENT_CHAT } from '../../../../../../shared/native-chat/every-agent-chat.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY as SURFACE } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY as CLIENT,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY as CHAT
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  type SourceControlActionRecipe,
  normalizeSourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { useSourceControlAgentActionDialog } from '../ai/useSourceControlAgentActionDialog'
import { renderHook, type RenderHookResult } from '@testing-library/react'
import { vi, type Mock } from 'vitest'

type RenderedSourceDialog = RenderHookResult<
  ReturnType<typeof useSourceControlAgentActionDialog>,
  unknown
> & {
  onStart: Mock
  onSaveAgentDefault: Mock
  launchPreferences: NonNullable<SourceControlActionRecipe['launchPreferences']>
}

export function renderDialog(
  chat: boolean,
  capable = true,
  initialRecipe?: SourceControlActionRecipe
): RenderedSourceDialog {
  const settings = { ...getDefaultSettings('/tmp/pr-3'), defaultTuiAgent: 'claude' as const }
  const launchPreferences = normalizeSourceControlActionRecipe(
    { launchPreferences: { agentId: 'codex', model: 'chosen' } },
    true
  )!.launchPreferences!
  settings.sourceControlAi!.actions = { resolveConflicts: { agentId: null, launchPreferences } }
  useAppStore.setState({
    settings: { ...settings, nativeChatProviders: chat ? EVERY_AGENT_CHAT : {} },
    detectedAgentIds: ['claude', 'codex'],
    localDetectedAgentIdsByContext: { host: ['claude', 'codex'] }
  })
  setLocalRuntimeCapabilitiesForTests([CHAT, CLIENT, ...(capable ? [SURFACE] : [])])
  const onStart = vi.fn().mockResolvedValue(true)
  const onSaveAgentDefault = vi.fn()
  const view = renderHook(() =>
    useSourceControlAgentActionDialog({
      open: true,
      initialRecipe,
      onOpenChange: () => {},
      actionId: 'resolveConflicts',
      title: '',
      description: '',
      baseCommandInput: 'fix',
      launchSource: 'source_control_recovery',
      savedAgentId: null,
      onStart,
      onSaveAgentDefault
    })
  )
  return { ...view, onStart, onSaveAgentDefault, launchPreferences }
}
