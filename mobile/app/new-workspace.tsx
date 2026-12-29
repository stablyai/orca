import { useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../src/navigation/route-param-reader'
import { NewWorkspaceHostPicker } from '../src/new-workspace/NewWorkspaceHostPicker'
import { NewWorkspaceOverlay } from '../src/new-workspace/NewWorkspaceOverlay'
import { readOfferedHostIds } from '../src/new-workspace/new-workspace-overlay-route'

/** Home's New Workspace, over Home: choose a desktop, then open the native launcher. */
export default function NewWorkspaceOverlayRoute() {
  const params = useLocalSearchParams<{ hostIds?: string | string[] }>()
  const [offered] = useState(() => readOfferedHostIds(firstParam(params.hostIds)))
  const [hostId, setHostId] = useState(offered.length === 1 ? offered[0] : null)
  return hostId === null ? (
    <NewWorkspaceHostPicker hostIds={offered} onPick={setHostId} />
  ) : (
    <NewWorkspaceOverlay hostId={hostId} />
  )
}
