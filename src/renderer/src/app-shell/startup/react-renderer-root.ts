import { createRoot, type Root } from 'react-dom/client'
import { ignoreAnimationIterationEvents } from './ignore-animation-iteration-events'

type RendererRootHotData = {
  orcaRendererRoot?: Root
}

export function getOrCreateRendererRoot(
  container: HTMLElement,
  hotData?: RendererRootHotData
): Root {
  const existingRoot = hotData?.orcaRendererRoot
  if (existingRoot) {
    return existingRoot
  }
  ignoreAnimationIterationEvents()
  const root = createRoot(container)
  if (hotData) {
    hotData.orcaRendererRoot = root
  }
  return root
}
