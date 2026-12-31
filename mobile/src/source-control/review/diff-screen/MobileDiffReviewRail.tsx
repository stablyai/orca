import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { MessageSquarePlus, X } from 'lucide-react-native'
import { CountBadge } from '../../../components/feedback/CountBadge'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../../components/nav-bar/PullDownMenu'
import { RailMainAction } from '../../../components/nav-bar/RailMainAction'
import { RailStepper } from '../../../components/nav-bar/RailStepper'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { NavRailSlot } from '../../../layout/nav-rail'
import type { MobileDiffReviewSteps } from './use-mobile-diff-review-steps'

/** The footer's one next step in the side strip, with the way out of picked lines over it. */
export function MobileDiffReviewRailActions({ steps }: { steps: MobileDiffReviewSteps }) {
  const { clearSelection, primary } = steps
  return (
    <>
      {clearSelection ? (
        <NavRailSlot slot="tools">
          <NavBarButton
            icon={X}
            accessibilityLabel={clearSelection.label}
            onPress={clearSelection.onPress}
          />
        </NavRailSlot>
      ) : null}
      <RailMainAction {...primary} />
    </>
  )
}

/** Before ⋯ in the side strip: the files on either side of this one, and its notes. */
export function MobileDiffReviewRailButtons({
  steps,
  place,
  actions,
  unsentNotes
}: {
  steps: MobileDiffReviewSteps
  place: { position: number; count: number }
  /** The ⋯ menu's, which holds what the note button does. */
  actions: readonly ActionSheetAction[]
  unsentNotes: number
}) {
  const t = useMobileTranslation()
  const anchor = useRef<HostInstance>(null)
  const [open, setOpen] = useState(false)
  const add = actions.find((action) => action.id === 'addFileNote')
  const send = actions.find((action) => action.id === 'sendUnsentNotes')
  return (
    <>
      <RailStepper previous={steps.previous} next={steps.next} place={place} />
      <NavBarButton
        ref={anchor}
        icon={MessageSquarePlus}
        accessibilityLabel={
          unsentNotes === 0
            ? t('components.diffReviewDrawers.addFileNote', 'Add File Note')
            : unsentNotes === 1
              ? t('components.diffReviewDrawers.unsentNotes_one', '{{count}} unsent note', {
                  count: unsentNotes
                })
              : t('components.diffReviewDrawers.unsentNotes_other', '{{count}} unsent notes', {
                  count: unsentNotes
                })
        }
        badge={unsentNotes > 0 ? <CountBadge count={unsentNotes} quiet /> : null}
        disabled={unsentNotes === 0 && add?.disabled}
        // Notes that wait to be sent put sending them a tap away; without any it goes straight to a new one.
        onPress={() => (unsentNotes === 0 ? add?.onPress() : setOpen(true))}
      />
      <PullDownMenu
        visible={open}
        anchorRef={anchor}
        groups={[[add, send].filter((action) => action !== undefined)]}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
