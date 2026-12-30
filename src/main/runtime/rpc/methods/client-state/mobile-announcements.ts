import { MobileAnnouncementsSeenParams } from '#shared/rpc-contract/client-ui/mobile-announcements-params'
import { defineMethod } from '../../core'

// Far more than one phone build carries, so an old id only falls off long after its announcement is gone.
const MAX_SEEN = 200

export const MOBILE_ANNOUNCEMENT_METHODS = [
  defineMethod({
    name: 'mobileAnnouncements.seen',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: MobileAnnouncementsSeenParams,
    handler: ({ add = [] }, { runtime, pairedDevicePairedAt }) => {
      const { commands } = runtime.parts
      const saved = commands.getUIState().mobileAnnouncementsSeen ?? []
      const fresh = add.filter((id) => !saved.includes(id))
      const seen = [...new Set([...saved, ...fresh])].slice(-MAX_SEEN)
      if (fresh.length > 0) {
        commands.updateUIState({ mobileAnnouncementsSeen: seen })
      }
      return { seen, pairedAt: pairedDevicePairedAt ?? null }
    }
  })
]
