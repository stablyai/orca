import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ActiveOption } from './tab-create-entry-active-option'
import type { TabEntryOption } from './tab-create-entry-classifier'
import { getTabEntryChooseActionMessage } from './tab-create-entry-copy'
import { ensureListedDomainParserLoaded } from './tab-create-entry-url-classification'

/**
 * Retains an Enter intent scoped to the current menu, workspace, and unchanged query while the lazy
 * ICANN domain parser loads, then re-evaluates through the same file and network safeguards.
 */
export function useTabCreateEntryDomainSubmit(args: {
  menuOpen: boolean
  disabled: boolean
  pending: boolean
  query: string
  worktreeId: string
  domainReadiness: 'ready' | 'loading' | 'failed'
  fileListLoading: boolean
  selectedActiveOption: ActiveOption | undefined
  activeOptionsCount: number
  statusOption: TabEntryOption | undefined
  statusMessage: string
  onSubmitOption: (option: ActiveOption) => void
  onError: (message: string) => void
  onSelectionGuidance: (message: string) => void
}): {
  isWaitingForDomain: boolean
  queueDomainSubmit: () => void
  cancelDomainSubmit: () => void
} {
  const {
    menuOpen,
    disabled,
    pending,
    query,
    worktreeId,
    domainReadiness,
    fileListLoading,
    selectedActiveOption,
    activeOptionsCount,
    statusOption,
    statusMessage,
    onSubmitOption,
    onError,
    onSelectionGuidance
  } = args
  const [intent, setIntent] = useState<{ id: number; query: string; worktreeId: string } | null>(
    null
  )
  const nextIntentIdRef = useRef(0)
  const consumedIntentIdRef = useRef(0)
  const submitRef = useRef(onSubmitOption)
  const errorRef = useRef(onError)
  const guidanceRef = useRef(onSelectionGuidance)
  useLayoutEffect(() => {
    submitRef.current = onSubmitOption
    errorRef.current = onError
    guidanceRef.current = onSelectionGuidance
  })

  const matchingIntent =
    intent !== null &&
    menuOpen &&
    !disabled &&
    !pending &&
    intent.query === query &&
    intent.worktreeId === worktreeId
      ? intent
      : null

  const queueDomainSubmit = useCallback(() => {
    const id = ++nextIntentIdRef.current
    setIntent({ id, query, worktreeId })
    void ensureListedDomainParserLoaded()
  }, [query, worktreeId])

  const cancelDomainSubmit = useCallback(() => {
    // A pending effect can still see the old intent before the state update commits.
    consumedIntentIdRef.current = nextIntentIdRef.current
    setIntent(null)
  }, [])

  useEffect(() => {
    if (
      !matchingIntent ||
      consumedIntentIdRef.current === matchingIntent.id ||
      domainReadiness === 'loading' ||
      fileListLoading
    ) {
      return
    }
    consumedIntentIdRef.current = matchingIntent.id
    // The classifier shows the lookup failure alongside choices. A form error would hide them.
    if (domainReadiness === 'failed') {
      return
    }
    if (selectedActiveOption) {
      submitRef.current(selectedActiveOption)
      return
    }
    if (activeOptionsCount > 0) {
      guidanceRef.current(getTabEntryChooseActionMessage())
      return
    }
    if (statusOption?.classification.kind === 'blocked') {
      errorRef.current(statusMessage)
    }
  }, [
    activeOptionsCount,
    domainReadiness,
    fileListLoading,
    matchingIntent,
    selectedActiveOption,
    statusMessage,
    statusOption?.classification.kind
  ])

  return {
    isWaitingForDomain: matchingIntent !== null && domainReadiness === 'loading',
    queueDomainSubmit,
    cancelDomainSubmit
  }
}
