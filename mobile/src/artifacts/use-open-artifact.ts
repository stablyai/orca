import { useRouter } from 'expo-router'
import { artifactHref, type MobileArtifact } from './artifact-list'

export function useOpenArtifact(): {
  open: (item: MobileArtifact) => void
  /** False where a tap leaves for the browser. */
  opensHere: boolean
} {
  const router = useRouter()
  return { open: (item) => router.push(artifactHref(item)), opensHere: true }
}
