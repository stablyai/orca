import { toast } from 'sonner'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useMemo, useState } from 'react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { readyAgentIds } from '../../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { sourceControlRepoAgentRows } from '@/lib/source-control/ai/source-control-agent-picker'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'

export type SaveProjectAgent = (
  id: string,
  updates: ProjectUpdateArgs['updates']
) => void | Promise<unknown>

export function ProjectDefaultAgentRow({
  repo,
  project,
  save
}: {
  repo: Repo
  project: Project
  save: SaveProjectAgent
}) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const { target, detectionTarget } = sourceControlRepoAgentRows(repo)
  const scope = useMemo(() => ({ repoId: repo.id }), [repo.id])
  const contextKey = useAppStoreFieldsWhen(
    detectionTarget?.kind === 'local',
    ['projects', 'repos', 'settings'],
    (state) => {
      const projectRuntime = getLocalRepoProjectExecutionRuntimeContext(
        state,
        repo.id,
        undefined,
        getCachedLocalProjectRuntimeWslContext()
      )
      return localAgentInventoryContextKey({ projectRuntime })
    },
    undefined
  )
  const { model, preferences } = useAgentMenuObservation(
    target,
    true,
    detectionTarget?.kind === 'local'
      ? { ...detectionTarget, project: scope, contextKey }
      : detectionTarget
  )
  const agents = model.state === 'settled' ? readyAgentIds(model.rows) : []
  const inheritLabel = t('settings.project.hub.followGlobal', 'Follow global')
  const saved = project.config?.agentDefaults?.newTabAgent
  const inventoryKnown = model.state === 'settled' && model.detection.detectedIds !== null
  const selected =
    isTuiAgent(saved) &&
    !preferences.disabledTuiAgents?.includes(saved) &&
    (!inventoryKnown || agents.includes(saved))
      ? saved
      : null
  const change = async (value: string) => {
    const agentDefaults = { ...project.config?.agentDefaults }
    if (isTuiAgent(value)) {
      agentDefaults.newTabAgent = value
    } else {
      delete agentDefaults.newTabAgent
    }
    setSaving(true)
    const result = await Promise.resolve()
      .then(() => save(project.id, { config: { ...project.config, agentDefaults } }))
      .catch(() => false)
      .finally(() => setSaving(false))
    if (result === false) {
      toast.error(
        t(
          'settings.agents.saveFailed',
          'Couldn’t save agent settings. Check the host connection and try again.'
        )
      )
    }
  }
  return (
    <SettingsRow
      labelId="project-default-agent"
      label={t('settings.project.hub.newTabAgent', 'New tab agent')}
      control={
        <Select
          value={saved ?? 'inherit'}
          onValueChange={change}
          disabled={saving || model.state === 'loading'}
        >
          <SelectTrigger size="sm" aria-labelledby="project-default-agent">
            <SelectValue>{selected ? TUI_AGENT_DISPLAY_NAMES[selected] : inheritLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="inherit">{inheritLabel}</SelectItem>
            {agents.map((agent) => (
              <SelectItem key={agent} value={agent}>
                {TUI_AGENT_DISPLAY_NAMES[agent]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
