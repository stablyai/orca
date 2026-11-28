import { useState } from 'react'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../../platform/haptics/haptics'
import {
  useHostProjectGroups,
  type HostProjectGroup
} from '../../../project-admission/use-host-project-groups'
import type { ProjectAdmissionHost } from '../../../project-admission/use-project-admission-hosts'
import { getNewWorkspaceRunTarget } from '../../source-selection/presentation/new-workspace-project-targets'
import { createGroupWorkspace } from '../group-workspace-create'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { uncertainCreateMessage } from '../runtime/new-workspace-create-copy'

/** A group row in the project picker. */
export type NewWorkspaceGroupOption = {
  id: string
  label: string
  detail: string
  group: HostProjectGroup
}

/** New workspace on a project group: its picker rows, the pick, and the folder workspace it creates. */
export function useNewWorkspaceGroupTarget(args: {
  hosts: readonly ProjectAdmissionHost[]
  active: boolean
  repos: readonly MobileWorkspaceRepo[]
  hostPlatform: NodeJS.Platform | null
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  name: string
  agent: TuiAgent | '__blank__'
  setError: (error: string) => void
  onCreated: (
    worktreeId: string,
    name: string,
    warning?: string,
    executionHost?: ExecutionHostId
  ) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const groups = useHostProjectGroups(args.hosts, args.active)
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const selected = groups.find((entry) => entry.key === pickedKey) ?? null
  const options: NewWorkspaceGroupOption[] = groups.map((entry) => {
    const hostId = entry.host.executionHost ?? LOCAL_EXECUTION_HOST_ID
    const count = args.repos.filter(
      (repo) => repo.projectGroupId === entry.group.id && getRepoExecutionHostId(repo) === hostId
    ).length
    return {
      id: `group:${entry.key}`,
      label: entry.group.name,
      detail:
        count === 1
          ? t('newWorkspace.groupProjects_one', 'Group · {{count}} project', { count })
          : t('newWorkspace.groupProjects_other', 'Group · {{count}} projects', { count }),
      group: entry
    }
  })
  const runTarget = selected
    ? {
        ...getNewWorkspaceRunTarget(
          {
            id: selected.group.id,
            displayName: selected.group.name,
            path: selected.group.parentPath ?? '',
            ...(selected.host.executionHost ? { executionHostId: selected.host.executionHost } : {})
          },
          args.hostPlatform,
          args.hostLabelById
        )
      }
    : null

  async function create(): Promise<void> {
    if (!selected || creating) {
      return
    }
    setCreating(true)
    args.setError('')
    try {
      const result = await createGroupWorkspace({
        client: selected.host.client,
        projectGroupId: selected.group.id,
        name: args.name.trim(),
        agent: args.agent === '__blank__' ? null : args.agent
      })
      if ('error' in result) {
        triggerError()
        // A lost reply may have made it: another create would be a second workspace.
        args.setError(result.uncertain ? uncertainCreateMessage(false) : result.error)
        return
      }
      triggerSuccess()
      args.onClose()
      args.onCreated(result.worktreeId, result.name, result.warning, selected.host.executionHost)
    } finally {
      setCreating(false)
    }
  }

  return {
    options,
    selected,
    selectedOptionId: selected ? `group:${selected.key}` : null,
    runTarget,
    creating,
    pick: (group: HostProjectGroup) => setPickedKey(group.key),
    clear: () => setPickedKey(null),
    create
  }
}
