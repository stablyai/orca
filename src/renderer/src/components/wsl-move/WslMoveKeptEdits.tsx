import React, { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { WslMoveKeptEditsCard } from './WslMoveKeptEditsCard'
import { useHoldWslSidebarAsk, useWslSidebarAskTurn } from './wsl-sidebar-ask-order'
import {
  answerKeptEdits,
  isKeptEditHostConnected,
  KEPT_EDITS_PER_OPEN,
  keptEditsToOffer,
  openKeptEdits
} from './wsl-move-kept-edits-offer'

const NONE: readonly WslMoveKeptEdit[] = []

/** The kept edits worth offering now; asks again when a host they moved to connects. */
function useKeptEditsToOffer(): readonly WslMoveKeptEdit[] {
  const isReady = useAppStoreFields(
    ['workspaceSessionReady', 'runtimeEnvironmentCatalogHydrated'],
    (state) => state.workspaceSessionReady && state.runtimeEnvironmentCatalogHydrated
  )
  const answered = useAppStoreKey('settings', (settings) => settings?.wslMoveKeptEditsAnswered)
  const [kept, setKept] = useState(NONE)
  const [offered, setOffered] = useState(NONE)
  const compared = useRef(new Map<string, boolean>())
  const environmentIds = useMemo(
    () => [...new Set(kept.map(({ environmentId }) => environmentId))],
    [kept]
  )
  const connected = useAppStoreFields(['runtimeStatusByEnvironmentId'], (state) =>
    environmentIds.filter((id) => isKeptEditHostConnected(state, id)).join('\n')
  )
  useEffect(() => {
    if (!isReady) {
      return
    }
    let isCurrent = true
    void window.api.wslMove
      .listKeptEdits()
      .then((edits) => isCurrent && edits.length > 0 && setKept(edits))
      .catch(() => {})
    return () => {
      isCurrent = false
    }
  }, [isReady])
  useEffect(() => {
    if (kept.length === 0) {
      return
    }
    let isCurrent = true
    void keptEditsToOffer(kept, compared.current).then((edits) => isCurrent && setOffered(edits))
    return () => {
      isCurrent = false
    }
  }, [kept, connected, answered])
  return offered
}

export default function WslMoveKeptEdits(): React.JSX.Element | null {
  const t = useTranslate()
  const edits = useKeptEditsToOffer()
  const [isLater, setIsLater] = useState(false)
  const [opening, setOpening] = useState(false)
  useHoldWslSidebarAsk('wsl-kept-edits', opening)
  const isShown = useWslSidebarAskTurn('wsl-kept-edits', edits.length > 0 && !isLater)
  if (!isShown) {
    return null
  }
  const open = (): void => {
    setOpening(true)
    void openKeptEdits(edits)
      .then((isOpen) => {
        if (!isOpen) {
          toast.error(
            t(
              'wslMove.keptEdits.openFailed',
              "Some edits couldn't be opened. Open a workspace and try again."
            )
          )
        }
      })
      .finally(() => setOpening(false))
  }
  return (
    <WslMoveKeptEditsCard
      edits={edits}
      perOpen={KEPT_EDITS_PER_OPEN}
      opening={opening}
      onOpen={open}
      onLater={() => setIsLater(true)}
      onHide={() => void answerKeptEdits(edits)}
    />
  )
}
