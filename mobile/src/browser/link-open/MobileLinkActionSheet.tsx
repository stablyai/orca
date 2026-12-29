import { useLayoutEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, Globe } from 'lucide-react-native'
import { ActionSheetModal, type ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { openExternalLink } from '../../platform/external-links/external-link'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import type { OpenUrlInOrca } from '../tab-navigation/use-open-url-in-orca'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// Choices for a tapped web link: Orca's browser on the host, the phone's browser, or the clipboard.
export function MobileLinkActionSheet(props: {
  url: string
  // Called once the sheet has slid away; the URL stays on screen until then.
  onClose: () => void
  // Absent where an Orca browser tab cannot open (a host without streaming, or an older one in the Floating Workspace).
  openInOrca?: OpenUrlInOrca
}): React.JSX.Element {
  const { url, onClose, openInOrca } = props
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [visible, setVisible] = useState(true)
  // Back, drags and backdrop taps animate before onClose runs.
  const phase = useRef<'open' | 'dismissing' | 'closed'>('open')
  const [copied, setCopied] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const pending = useRef<Promise<boolean> | null>(null)
  const clearPending = () => {
    pending.current = null
    setWaiting(false)
  }
  // Hidden chats retain state. Ignore pending work when a different link or visit takes over.
  useLayoutEffect(() => clearPending, [url, openInOrca])
  const close = () => {
    phase.current = 'closed'
    clearPending()
    setVisible(false)
  }
  const tryOrca = () => {
    if (phase.current !== 'open' || pending.current || !openInOrca) {
      return
    }
    let waitForSlot: Promise<boolean> | undefined
    const opening = openInOrca(url, (ready) => {
      waitForSlot = ready
    })
    const request = waitForSlot ?? opening
    pending.current = request
    setWaiting(true)
    void request
      .catch(() => false)
      .then((accepted) => {
        if (pending.current !== request) {
          return
        }
        clearPending()
        if (!accepted) {
          return
        }
        if (waitForSlot) {
          tryOrca()
        } else {
          close()
        }
      })
  }
  const actions: ActionSheetAction[] = []
  if (openInOrca) {
    actions.push({
      id: 'openInOrca',
      label: t('session.linkActionSheet.openInOrca', 'Open in Orca browser'),
      icon: Globe,
      loading: waiting,
      skipAutoClose: true,
      onPress: tryOrca
    })
  }
  actions.push(
    {
      // The phone's default browser, whichever the person set.
      id: 'openInBrowser',
      label: t('session.linkActionSheet.openInBrowser', 'Open in system browser'),
      icon: ExternalLink,
      skipAutoClose: true,
      onPress: () => {
        if (phase.current === 'open') {
          close()
          void openExternalLink(url)
        }
      }
    },
    {
      id: 'copyLink',
      label: copied
        ? t('common.copied', 'Copied')
        : t('session.linkActionSheet.copyLink', 'Copy link'),
      icon: Copy,
      onPress: () => {
        void clipboard.writeText(url).then(
          () => setCopied(true),
          () => triggerError()
        )
      }
    }
  )
  return (
    <ActionSheetModal
      visible={visible}
      title={url}
      actions={actions}
      onClose={close}
      onDismissChange={(dismissing) => {
        if (phase.current !== 'closed') {
          phase.current = dismissing ? 'dismissing' : 'open'
          if (dismissing) {
            clearPending()
          }
        }
      }}
      onAfterClose={onClose}
    />
  )
}
