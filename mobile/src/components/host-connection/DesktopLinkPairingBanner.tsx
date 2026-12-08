import { Banner } from '../../ui/components/Banner'
import { useDesktopLinkPairingCopy } from './desktop-link-pairing-copy'

/** A phone paired with a desktop link stays connected, but its host shows it no chats until it pairs again. */
export function DesktopLinkPairingBanner({ onRepair }: { onRepair: () => void }) {
  const copy = useDesktopLinkPairingCopy()
  return (
    <Banner
      tone="danger"
      title={copy.title}
      body={copy.message}
      action={{ label: copy.repair, onPress: onRepair }}
      className="mx-4 my-2"
    />
  )
}
