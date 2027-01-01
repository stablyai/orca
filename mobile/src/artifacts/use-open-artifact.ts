import { useRouteHandoff } from '../navigation/route-handoff'
import { artifactHref, type MobileArtifact } from './artifact-list'

export function useOpenArtifact(): {
  open: (item: MobileArtifact) => void
  /** False where a tap leaves for the browser. */
  opensHere: boolean
} {
  const router = useRouteHandoff()
  return { open: (item) => router.push(artifactHref(item)), opensHere: true }
}
