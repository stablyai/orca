// The chat's Slack sheet on the phone: the desktop menu's switch, audience line and Open in Slack.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { failToast } from '../../../components/feedback/fail-toast'
import { TransientToast, useTransientToast } from '../../../components/feedback/TransientToast'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { ListRow } from '../../../components/list/ListGroup'
import { SwitchRow } from '../../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../platform/external-links/external-link'
import type { SlackMirrorStatus } from '#shared/connectors/connector-slack-mirror-contract'
import { slackMirrorView, slackThreadUrl } from '#shared/connectors/slack-mirror-state'
import type { MobileSlackMirror } from './use-mobile-slack-mirror'
import { useMobileSlackMirrorCopy } from './mobile-slack-mirror-copy'

export function MobileSlackMirrorSheet({
  mirror,
  open,
  onClose,
  showChatToast
}: {
  mirror: MobileSlackMirror | null
  open: boolean
  onClose: () => void
  /** The chat's own toast, for a failure that lands once the sheet no longer covers it. */
  showChatToast: (message: string) => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const say = useMobileSlackMirrorCopy()
  const { message, showToast } = useTransientToast()
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  }, [open])
  const statusKey = mirror
    ? `${mirror.link.bot.botId}\u0000${mirror.link.sessionId}\u0000${mirror.link.externalId}`
    : null
  const [statusState, setStatusState] = useState<{
    key: string
    status: SlackMirrorStatus
  } | null>(null)
  const readStatus = mirror?.status ?? null
  const readStatusRef = useRef(readStatus)
  useEffect(() => {
    readStatusRef.current = readStatus
  }, [readStatus])
  useEffect(() => {
    const read = readStatusRef.current
    if (!open || !statusKey || !read) {
      return
    }
    let current = true
    void read().then((next) => {
      if (current && next) {
        setStatusState({ key: statusKey, status: next })
      }
    })
    return () => {
      current = false
    }
    // Read once per opening or thread change.
  }, [open, statusKey])
  if (!mirror) {
    return null
  }
  const setOn = async (on: boolean): Promise<void> => {
    if (!(await mirror.setOn(on))) {
      failToast(
        openRef.current ? showToast : showChatToast,
        t(
          'components.native-chat.slackMirror.changeFailed',
          "Couldn't change Slack posting. Try again."
        )
      )
    }
  }
  const status = statusState?.key === statusKey ? statusState.status : null
  const view = slackMirrorView(mirror.link, mirror.botName, status ?? undefined)
  const url = slackThreadUrl(mirror.link)
  return (
    <BottomDrawer visible={open} onClose={onClose}>
      <SheetHeader title={say(view.heading)} onClose={onClose} />
      <SwitchRow
        label={t('components.native-chat.slackMirror.switch', 'Post this chat to Slack')}
        detail={say(view.detail)}
        value={view.on}
        disabled={view.blocked !== null}
        onChange={(on) => void setOn(on)}
      />
      {url ? (
        <ListRow
          title={t('components.native-chat.connectorAsker.open', 'Open in {{source}}', {
            source: 'Slack'
          })}
          onPress={() => openExternalLink(url)}
        />
      ) : null}
      <TransientToast message={message} bottomInset={0} />
    </BottomDrawer>
  )
}
