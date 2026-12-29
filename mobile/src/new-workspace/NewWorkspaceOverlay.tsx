import { HostProtocolGate } from '../components/host-connection/HostProtocolGate'
import { MobileDictationHostProvider } from '../dictation/mobile-dictation-host'
import { MobileDictationPillLayer } from '../dictation/MobileDictationPill'
import { NewWorkspaceLauncher } from './NewWorkspacePageScreen'
import { OpenHostListInstead } from './open-host-list-instead'

// Home owns this launcher even when a paired desktop serves an older workspace page.
export function NewWorkspaceOverlay({ hostId }: { hostId: string }) {
  return (
    <HostProtocolGate hostId={hostId} blocked={<OpenHostListInstead hostId={hostId} />}>
      <MobileDictationHostProvider>
        <NewWorkspaceLauncher hostId={hostId} />
        <MobileDictationPillLayer />
      </MobileDictationHostProvider>
    </HostProtocolGate>
  )
}
