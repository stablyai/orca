import React, { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { WslMoveKeptEdit } from '#shared/wsl-move/wsl-move-kept-edit'
import { WslMoveKeptEditsCard } from './WslMoveKeptEditsCard'
import {
  useHoldWslSidebarAsk,
  useWslSidebarAskTurn
} from '../sidebar-prompts/wsl-sidebar-ask-order'
import {
  answerKeptEdits,
  isKeptEditHostConnected,
  KEPT_EDITS_PER_OPEN,
  keptEditsThisStart,
  keptEditsToOffer,
  openKeptEdits
} from './wsl-move-kept-edits-offer'

const NONE: readonly WslMoveKeptEdit[] = []

/** The kept edits worth offering now; asks again when a host they moved to connects. */
function useKeptEditsToOffer(): [readonly WslMoveKeptEdit[], listAgain: () => void] {
  const isReady = useAppStoreFields(
    ['workspaceSessionReady', 'runtimeEnvironmentCatalogHydrated'],
    (state) => state.workspaceSessionReady && state.runtimeEnvironmentCatalogHydrated
  )
  const answered = useAppStoreKey('settings', (settings) => settings?.wslMoveKeptEditsAnswered)
  const [kept, setKept] = useState(NONE)
  const [round, setRound] = useState(0)
  const [offered, setOffered] = useState(NONE)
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
      .then((edits) => isCurrent && setKept(edits.length > 0 ? edits : NONE))
      .catch(() => {})
    return () => {
      isCurrent = false
    }
  }, [isReady, round])
  useEffect(() => {
    if (kept.length === 0) {
      setOffered(NONE)
      return
    }
    let isCurrent = true
    void keptEditsToOffer(kept, keptEditsThisStart.compared).then(
      (edits) => isCurrent && setOffered(edits)
    )
    return () => {
      isCurrent = false
    }
  }, [kept, connected, answered])
  return [offered, () => setRound((current) => current + 1)]
}

export default function WslMoveKeptEdits(): React.JSX.Element | null {
  const t = useTranslate()
  const [edits, listAgain] = useKeptEditsToOffer()
  const [isLater, setIsLater] = useState(keptEditsThisStart.isLater)
  const [opening, setOpening] = useState(false)
  useHoldWslSidebarAsk('wsl-kept-edits', opening)
  const isShown = useWslSidebarAskTurn('wsl-kept-edits', edits.length > 0 && !isLater)
  if (!isShown) {
    return null
  }
  const onAnswerNotSaved = (): void => {
    toast.error(
      t(
        'wslMove.keptEdits.answerNotSaved',
        "Orca couldn't save your choice, so this notice stays. Try again."
      )
    )
  }
  const later = (): void => {
    keptEditsThisStart.isLater = true
    setIsLater(true)
  }
  const open = (): void => {
    setOpening(true)
    void openKeptEdits(edits)
      .then(({ failed, handedOver }) => {
        // Not when the answer wasn't saved: the notice has to stay for another try.
        listAgain()
        if (handedOver > 0) {
          toast.info(
            t(
              'wslMove.keptEdits.handedOver',
              '{{count}} edits are now in their own workspace on the WSL host. If you don’t see them there, restart Orca.',
              {
                count: handedOver,
                defaultValue_one:
                  '{{count}} edit is now in its own workspace on the WSL host. If you don’t see it there, restart Orca.'
              }
            )
          )
        }
        if (failed > 0) {
          toast.error(
            t(
              'wslMove.keptEdits.openFailed',
              "Some edits couldn't be opened. Open a workspace and try again."
            )
          )
        }
      })
      .catch(onAnswerNotSaved)
      .finally(() => setOpening(false))
  }
  return (
    <WslMoveKeptEditsCard
      edits={edits}
      perOpen={KEPT_EDITS_PER_OPEN}
      opening={opening}
      onOpen={open}
      onLater={later}
      onHide={() => void answerKeptEdits(edits).catch(onAnswerNotSaved)}
    />
  )
}
