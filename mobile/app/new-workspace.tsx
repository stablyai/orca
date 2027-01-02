import { useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../src/navigation/route-param-reader'
import { NewWorkspaceOverlay } from '../src/new-workspace/NewWorkspaceOverlay'
import { readOfferedHostIds } from '../src/new-workspace/new-workspace-overlay-route'

/** New Workspace, over Home or a computer's screens. */
export default function NewWorkspaceOverlayRoute() {
  const params = useLocalSearchParams<{
    hostIds?: string | string[]
    overHost?: string | string[]
    resume?: string | string[]
    project?: string | string[]
  }>()
  const [offered] = useState(() => readOfferedHostIds(firstParam(params.hostIds)))
  const initialProject = firstParam(params.project) || undefined
  return (
    <NewWorkspaceOverlay
      offered={offered}
      overHost={firstParam(params.overHost) === '1'}
      resume={firstParam(params.resume) === '1'}
      initialProject={initialProject}
    />
  )
}
