import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react'
import type { BotMemoryFact } from '#shared/bot-memory-lines'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteShown } from '../../navigation/route-shown'
import { useBackClaim, type BackClaim } from '../../navigation/use-back-claim'
import { useSessionLeaveGuard } from '../../session/session-leave-guard'

export const BotDraftBackContext = createContext<RefObject<BackClaim> | null>(null)

/** The session header can leave a docked editor without going through its own Back button. */
export function useBotDraftBack(
  dirty: boolean,
  busy: boolean,
  label: string,
  discard: () => void,
  closeCleanFact?: () => void
) {
  const t = useMobileTranslation()
  const shown = useRouteShown()
  const slot = useContext(BotDraftBackContext)
  const [asking, setAsking] = useState(false)
  const back = () => {
    if (busy && dirty) {
      return true
    }
    if (closeCleanFact) {
      closeCleanFact()
    } else if (dirty) {
      setAsking(true)
    } else {
      return false
    }
    return true
  }
  useBackClaim(dirty || closeCleanFact ? back : null)
  // The list beside the page (an iPad, an opened foldable) replaces it without going through Back.
  useSessionLeaveGuard(dirty && shown ? (destination) => destination !== 'over' && back() : null)
  useLayoutEffect(() => {
    if (!slot || !shown || !dirty) {
      return
    }
    slot.current = back
    return () => {
      if (slot.current === back) {
        slot.current = null
      }
    }
  })
  return {
    back,
    prompt: asking ? (
      <ConfirmModal
        visible
        title={t('automations.mobile.discardChangesTitle', 'Discard changes?')}
        message={label}
        confirmLabel={t('automations.mobile.discard', 'Discard')}
        cancelLabel={t('automations.mobile.keepEditing', 'Keep editing')}
        destructive
        onConfirm={discard}
        onCancel={() => setAsking(false)}
      />
    ) : null
  }
}

export function useMemoryDrafts(busy: boolean) {
  const t = useMobileTranslation()
  const [editing, setEditing] = useState<{ fact: BotMemoryFact; draft: string } | null>(null)
  const [quickAdd, setQuickAdd] = useState('')
  const changed = editing && editing.draft !== editing.fact.text
  const guard = useBotDraftBack(
    Boolean(changed || quickAdd),
    busy,
    editing ? t('bots.memory.fact', 'Memory') : t('bots.memory.add', 'Add memory'),
    () => (editing ? setEditing(null) : setQuickAdd('')),
    editing && !changed ? () => setEditing(null) : undefined
  )
  return { editing, setEditing, quickAdd, setQuickAdd, guard }
}
