import { useState, type ReactNode } from 'react'
import { Modal, View } from 'react-native'
import type { HostProfile } from '../host-catalog/host-profile'
import { OutsideNavRail } from '../layout/nav-rail-scope'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { useBackClaim } from '../navigation/use-back-claim'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { ArtifactLibrary } from './ArtifactLibrary'

/** The page has no stack of its own at Home, so a computer's artifacts rise over it. */
export function useArtifactLibraryFrame(): {
  open: (host: HostProfile) => void
  frame: ReactNode
} {
  const [host, open] = useState<HostProfile | null>(null)
  const colors = useMobileColors()
  const insets = useWindowSafeAreaInsets()
  const reduceMotion = useReduceMotion()
  const close = () => open(null)
  useBackClaim(
    host
      ? () => {
          close()
          return true
        }
      : null
  )
  return {
    open,
    frame: host ? (
      <Modal visible animationType={reduceMotion ? 'none' : 'slide'} onRequestClose={close}>
        <View
          style={{
            flex: 1,
            backgroundColor: colors.groupedPage,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right
          }}
        >
          {/* Its own layer over the strip, so its buttons stay in its bar. */}
          <OutsideNavRail>
            <ArtifactLibrary host={host} onClose={close} />
          </OutsideNavRail>
        </View>
      </Modal>
    ) : null
  }
}
