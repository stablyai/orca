import { useState } from 'react'
import { Image } from 'react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import type { HomeTabId } from '../home/tabs/home-tabs'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing } from '../theme/mobile-theme'
import type { AnnouncementEntry } from './announcement'
import { ANNOUNCEMENT_CONTENTS } from './announcement-contents'
import { ANNOUNCEMENTS } from './announcements'
import { AnnouncementSheet } from './AnnouncementSheet'

const THUMB = 56
const thumbStyle = { width: THUMB, height: THUMB, borderRadius: radii.tile }

const LISTED = ANNOUNCEMENTS.flatMap((entry) => {
  const announcement = ANNOUNCEMENT_CONTENTS[entry.id]
  return announcement ? [{ entry, announcement }] : []
})

/** Every announcement this build carries, newest first, to play again. */
export function WhatsNewSheet(props: {
  visible: boolean
  onClose: () => void
  onOpenTab: (tab: HomeTabId) => void
}) {
  const { visible, onClose, onOpenTab } = props
  const t = useMobileTranslation()
  const [asked, setAsked] = useState<AnnouncementEntry | null>(null)
  const [playing, setPlaying] = useState<AnnouncementEntry | null>(null)
  return (
    <>
      <BottomDrawer
        visible={visible && asked === null}
        onClose={onClose}
        // One sheet at a time: iOS drops a second one while the first is closing.
        onAfterClose={() => setPlaying(asked)}
      >
        <SheetHeader
          title={t('whatsNew.title', 'What’s new')}
          trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: onClose }}
        />
        <ListGroup style={{ marginTop: spacing.lg }} separatorInset={THUMB + spacing.lg * 2}>
          {LISTED.map(({ entry, announcement: { art, pages } }) => (
            <ListRow
              key={entry.id}
              title={pages[0].title(t)}
              subtitle={pages[0].body(t)}
              leading={<Image source={art} style={thumbStyle} accessible={false} />}
              navigates
              onPress={() => setAsked(entry)}
            />
          ))}
        </ListGroup>
      </BottomDrawer>
      <AnnouncementSheet
        entry={playing}
        onOpenTab={onOpenTab}
        onClose={() => {
          setPlaying(null)
          setAsked(null)
          onClose()
        }}
      />
    </>
  )
}
