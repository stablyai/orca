import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { Button } from '../../../../ui/components/Button'

/** An unsent message's way forward when only a newer Orca on the chat's computer would take it. */
export function MobileNativeChatUnsentNoticeUpdate() {
  const { action } = useHostUpdateToast()
  // A server the computer updates has no phone action; its notice already names it.
  if (!action) {
    return null
  }
  return (
    <Button
      size="sm"
      variant="tertiary"
      label={action.label}
      onPress={action.onPress}
      className="self-end"
    />
  )
}
