import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ClockFading, CloudOff } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { loadErrorLine } from '../feedback/load-error-description'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import { isHostRouteUnreachableError, type HostMutationPhase } from '../../query/host-mutation'
import { readHostMutationDraft, setHostMutationDraft } from '../../query/host-mutation-drafts'
import { isHostNotConnectedError } from '../../query/host-query-errors'

// error null means the rename is still in flight; token tells this attempt from a later one.
type RenameAttempt = { token: object; error: string | null; phase: HostMutationPhase }

/**
 * One rename sheet over a draft-mode write: it never claims a name the desktop hasn't taken.
 * Offline, Save is off and the text is kept; a lost reply waits as "Not confirmed"; a refusal offers Retry.
 * Text the desktop couldn't take outlives the sheet in its draft slot; a plain Cancel drops it.
 */
export function useDraftRenameSheet({
  draftKey,
  currentName,
  blockedOffline,
  hostName,
  failureMessage,
  rename,
  onRenamed,
  onUnsavedChange
}: {
  /** The open target's draft slot, or null while the sheet is closed. */
  draftKey: string | null
  currentName: string
  blockedOffline: boolean
  hostName: string
  failureMessage: (reason: string) => string
  rename: (name: string, onPhase: (phase: HostMutationPhase) => void) => Promise<void>
  /** Called after an accepted rename while this sheet is still mounted. */
  onRenamed?: () => void
  /** For a drawer that outlives this sheet: whether it holds typed text, and false once the sheet goes. */
  onUnsavedChange?: (unsaved: boolean) => void
}) {
  const t = useMobileTranslation()
  const [shownKey, setShownKey] = useState(draftKey)
  const [value, setValue] = useState(
    () => (draftKey ? readHostMutationDraft(draftKey) : undefined) ?? currentName
  )
  const [openingValue, setOpeningValue] = useState(value)
  const [attempt, setAttempt] = useState<RenameAttempt | null>(null)
  // Each opening starts from the current name, or the text the desktop never took; closing keeps the text for the exit animation.
  if (draftKey !== shownKey) {
    setShownKey(draftKey)
    if (draftKey) {
      const opening = readHostMutationDraft(draftKey) ?? currentName
      setValue(opening)
      setOpeningValue(opening)
      setAttempt(null)
    }
  }
  // Typed text away from what the sheet opened with, so a backdrop tap or Back can keep it.
  const dirty = value !== openingValue
  useLayoutEffect(() => {
    onUnsavedChange?.(dirty)
    return () => onUnsavedChange?.(false)
  }, [dirty, onUnsavedChange])

  // Offline wins over an older refusal: Save is off, and the notice says why.
  const error = blockedOffline ? null : (attempt?.error ?? null)
  const busy = attempt !== null && attempt.error === null
  const unconfirmed = attempt?.phase === 'unconfirmed'
  const notice = unconfirmed
    ? {
        icon: ClockFading,
        text: t(
          'hostMutation.renameUnconfirmed',
          'Not confirmed yet. Orca checks the name when {{host}} is back.',
          { host: hostName }
        )
      }
    : blockedOffline
      ? {
          icon: CloudOff,
          text: t(
            'hostMutation.renameOffline',
            '{{host}} is offline. Your text stays here until you can save.',
            { host: hostName }
          )
        }
      : null

  // The slot is written when the target closes or the sheet unmounts, however the drawer was dismissed.
  const unsaved = notice !== null && value.trim() !== currentName ? value : null
  // Keyed, so a late success for one target never clears another target's text.
  const unsavedRef = useRef({ key: shownKey, text: unsaved })
  useEffect(() => {
    unsavedRef.current = { key: shownKey, text: unsaved }
  })
  useEffect(
    () => () => {
      if (shownKey && unsavedRef.current.key === shownKey) {
        setHostMutationDraft(shownKey, unsavedRef.current.text)
      }
    },
    [shownKey]
  )
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const activeTokenRef = useRef<object | null>(null)
  useLayoutEffect(() => {
    activeTokenRef.current = null
    return () => {
      activeTokenRef.current = null
    }
  }, [draftKey])

  async function submit(name: string) {
    if (!draftKey) {
      return
    }
    const key = draftKey
    const token = {}
    activeTokenRef.current = token
    setAttempt({ token, error: null, phase: 'pending' })
    triggerSelection()
    try {
      await rename(name, (phase) =>
        setAttempt((latest) =>
          latest?.token === token && phase !== 'idle' ? { ...latest, phase } : latest
        )
      )
      // Only the text this save sent is done; anything typed since (an older save landing late) stays.
      const sent = (text: string | null | undefined) => text?.trim() === name
      if (unsavedRef.current.key === key && sent(unsavedRef.current.text)) {
        unsavedRef.current = { key, text: null }
      }
      if (sent(readHostMutationDraft(key))) {
        setHostMutationDraft(key, null)
      }
      if (activeTokenRef.current === token) {
        activeTokenRef.current = null
      }
      setAttempt((latest) => (latest?.token === token ? null : latest))
      if (mountedRef.current) {
        onRenamed?.()
      }
    } catch (failure) {
      // A late reply after unmount, close, target change, or a newer attempt must neither buzz nor mark failed.
      if (activeTokenRef.current !== token) {
        return
      }
      activeTokenRef.current = null
      // Offline before it was sent: the offline notice says why, and the text waits.
      const failed = isHostNotConnectedError(failure)
        ? null
        : failureMessage(
            isHostRouteUnreachableError(failure)
              ? t('hostMutation.serverUnreachable', "Its server can't be reached.")
              : loadErrorLine(failure, t)
          )
      if (failed) {
        triggerError()
      }
      setAttempt((latest) =>
        latest?.token === token ? (failed ? { token, error: failed, phase: 'idle' } : null) : latest
      )
    }
  }

  return {
    value,
    dirty,
    submit,
    sheetProps: {
      value,
      onChangeText: setValue,
      error,
      busy,
      notice,
      submitBlocked: blockedOffline,
      submitLabel: error
        ? t('common.retry', 'Retry')
        : unconfirmed
          ? t('hostMutation.saving', 'Saving')
          : undefined
    }
  }
}
