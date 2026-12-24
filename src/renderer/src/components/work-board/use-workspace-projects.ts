import { useEffect, useState } from 'react'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrcaWorkspaceProject } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import { joinPath } from '@/lib/path'

/** Projects declared in the workspace root's orca.yaml; empty when there is none. */
export function useWorkspaceProjects(args: {
  target: RuntimeClientTarget | null
  workspace: string | null
  root: string | null
  connectionId?: string
  /** Changes when the root listing reloads, so an edited orca.yaml is picked up. */
  revision?: unknown
}): OrcaWorkspaceProject[] {
  const { target, workspace, root, connectionId, revision } = args
  const [projects, setProjects] = useState<OrcaWorkspaceProject[]>([])
  const targetKey = target ? JSON.stringify(target) : null
  useEffect(() => {
    if (!target || !workspace || !root) {
      setProjects([])
      return
    }
    let cancelled = false
    readRuntimeFileContent({
      target,
      filePath: joinPath(root, 'orca.yaml'),
      relativePath: 'orca.yaml',
      worktreeId: workspace,
      ...(connectionId ? { connectionId } : {})
    })
      .then((result) => {
        if (!cancelled) {
          setProjects(
            result.isBinary || !result.content
              ? []
              : (parseOrcaYaml(result.content)?.projects ?? [])
          )
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjects([])
        }
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, workspace, root, connectionId, revision])
  return projects
}
