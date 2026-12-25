import { useEffect, useRef, useState } from 'react'
import { PickerModal } from '../../components/sheets/PickerModal'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  listMobileClaudeAccounts,
  mobileClaudeAccountChoiceOf,
  mobileClaudeAccountChoices,
  mobileClaudeAccountMoveRefusalText,
  moveMobileTerminalClaudeAccount,
  readMobileClaudeSessionAccount,
  type MobileClaudeAccountChoice,
  type MobileClaudeMoveTarget,
  type MobileTerminalClaudeAccountMove
} from './mobile-terminal-claude-account-move'
import { errorMessage } from '../../../../src/shared/errors/error-message'

type LoadedAccounts = {
  choices: MobileClaudeAccountChoice[]
  current: string | undefined
  target: MobileClaudeMoveTarget
}

/** A move the host refused because Claude is mid-turn; the picker has already closed. */
type StopRequest = {
  client: RpcClient
  move: MobileTerminalClaudeAccountMove
  choice: MobileClaudeAccountChoice
  /** The conversation and terminal the picker opened on, so Stop and move leaves newer ones alone. */
  target: MobileClaudeMoveTarget
}

/** Lists the paired computer's Claude accounts with the one its host says the terminal runs on
 *  checked, and moves the terminal to the one picked. A mid-turn Claude moves only after the user
 *  confirms the stop. `showToast` and `onClose` must keep their identity: a change reloads the
 *  accounts. */
export function MobileClaudeAccountMoveSheet({
  move,
  client,
  showToast,
  onClose
}: {
  move: MobileTerminalClaudeAccountMove | null
  client: RpcClient | null
  showToast: (message: string, durationMs?: number) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const [loaded, setLoaded] = useState<LoadedAccounts | null>(null)
  const [stopFor, setStopFor] = useState<StopRequest | null>(null)
  // The confirm waits until the picker is gone, closing included: iOS refuses a second sheet over
  // it, and a picker reopened (or still loading) during a slow move must come first.
  const [pickerClosing, setPickerClosing] = useState(false)
  // Only the latest move may ask to stop a turn; an older answer arrives too late to count.
  const latestMove = useRef(0)
  useEffect(() => {
    setLoaded(null)
    if (!move || !client) {
      return
    }
    let live = true
    Promise.all([
      listMobileClaudeAccounts(client),
      readMobileClaudeSessionAccount(client, move)
    ]).then(
      ([claude, session]) => {
        if (!live) {
          return
        }
        // A move binds to one conversation; reopening the menu reads the terminal's anew.
        if (session.sessionId === null || session.terminal === null) {
          showToast(mobileClaudeAccountMoveRefusalText(t, 'no_session'), 4000)
          onClose()
        } else {
          setLoaded({
            choices: mobileClaudeAccountChoices(claude, session, t),
            current: mobileClaudeAccountChoiceOf(session.folder),
            target: { sessionId: session.sessionId, terminal: session.terminal }
          })
        }
      },
      (error: unknown) => {
        if (live) {
          triggerError()
          showToast(errorMessage(error), 4000)
          onClose()
        }
      }
    )
    return () => {
      live = false
    }
  }, [move, client, t, showToast, onClose])

  const runMove = async (request: StopRequest, stopWork: boolean): Promise<void> => {
    latestMove.current += 1
    const attempt = latestMove.current
    setStopFor(null)
    try {
      const result = await moveMobileTerminalClaudeAccount(
        request.client,
        request.move,
        request.choice.value,
        stopWork,
        request.target
      )
      if (result.ok) {
        showToast(
          t('session.claudeAccountMove.moved', 'Terminal moved to {{account}}', {
            account: request.choice.label
          }),
          3000
        )
      } else if (result.reason === 'working') {
        if (attempt === latestMove.current) {
          setStopFor(request)
        }
      } else {
        triggerError()
        showToast(mobileClaudeAccountMoveRefusalText(t, result.reason), 4000)
      }
    } catch (error) {
      triggerError()
      showToast(errorMessage(error), 4000)
    }
  }

  return (
    <>
      <PickerModal
        visible={move !== null && loaded !== null}
        title={t('session.claudeAccountMove.title', 'Claude account')}
        subtitle={t('session.claudeAccountMove.hint', 'Restarts and resumes on that account.')}
        options={(loaded?.choices ?? []).map((choice) => ({
          value: choice.value,
          label: choice.label,
          subtitle: choice.needsSignIn
            ? t('session.claudeAccountMove.needsSignIn', 'Sign in first')
            : choice.otherOrganization
              ? t('session.claudeAccountMove.otherOrganizationHint', 'Other organization')
              : undefined,
          disabled:
            choice.needsSignIn || choice.otherOrganization || choice.value === loaded?.current
        }))}
        selected={loaded?.current ?? ''}
        onSelect={(value) => {
          const choice = loaded?.choices.find((candidate) => candidate.value === value)
          if (move && client && loaded && choice && value !== loaded.current) {
            void runMove({ client, move, choice, target: loaded.target }, false)
          }
        }}
        onClose={() => {
          setPickerClosing(true)
          onClose()
        }}
        onAfterClose={() => setPickerClosing(false)}
      />
      <ConfirmModal
        visible={stopFor !== null && move === null && !pickerClosing}
        title={t('session.claudeAccountMove.working', 'Claude is working in this terminal')}
        message={t(
          'session.claudeAccountMove.workingDescription',
          "Moving it now stops Claude's work in this terminal."
        )}
        confirmLabel={t('session.claudeAccountMove.stopAndMove', 'Stop and move')}
        destructive
        onConfirm={() => {
          if (stopFor) {
            void runMove(stopFor, true)
          }
        }}
        onCancel={() => setStopFor(null)}
      />
    </>
  )
}
