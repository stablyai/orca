import { runKeyedSerializedOperation } from '../../../../../../shared/concurrency/keyed-serialized-operations'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'

export type EnvChange = {
  key: string
  value: string | undefined
  /** Undo only while the value is still the one that operation wrote. */
  expected?: string | undefined
}

// Toast actions can outlive the settings panel. Serialize across mounts, not per component.
const pendingWrites = new Map<string, Promise<void>>()

export function saveProjectEnvChanges(
  projectId: string,
  changes: EnvChange[],
  getProject: () => Pick<Project, 'config'> | undefined,
  update: (id: string, updates: ProjectUpdateArgs['updates']) => void | Promise<unknown>
): Promise<EnvChange[] | null> {
  return runKeyedSerializedOperation(pendingWrites, projectId, async () => {
    const project = getProject()
    if (!project) {
      return null
    }
    const envVars = { ...project.config?.envVars }
    const undo: EnvChange[] = []
    for (const change of changes) {
      const { key, value } = change
      const previous = Object.hasOwn(envVars, key) ? envVars[key] : undefined
      if (previous === value || ('expected' in change && previous !== change.expected)) {
        continue
      }
      undo.push({ key, value: previous, expected: value })
      // Written last: a Windows launch uses the later of two names that differ only in case.
      delete envVars[key]
      if (value !== undefined) {
        envVars[key] = value
      }
    }
    const saved = await update(projectId, { config: { ...project.config, envVars } })
    return saved === false ? null : undo
  })
}
