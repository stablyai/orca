import { useCallback, useRef, useState } from 'react'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { launchAgentWithPrompt, promptedLaunchNotice } from './pr-ai-triage-launch'
import type { LaunchedAgentOpens } from '../../../session/agent-launch/launched-agent-opener'
import {
  resolveMobileAgentLaunchAvailability,
  type MobileAgentLaunchAvailability
} from '../../../session/agent-launch/mobile-agent-launch-availability'
import { offlineRefusal, useRefusalExpiry } from '../../../query/offline-refusal'

export type PrAiTriageKey = 'fix-checks' | 'resolve-conflicts' | 'resolve-comments'

const TRIAGE_LAUNCH = {
  'fix-checks': { actionId: 'fixChecks', launchSource: 'task_page' },
  'resolve-conflicts': { actionId: 'resolveConflicts', launchSource: 'conflict_resolution' },
  // Desktop's Resolve comments with AI action and launch source.
  'resolve-comments': { actionId: 'resolveComments', launchSource: 'task_page' }
} as const

export type PrAiTriageLaunchNotice = {
  success: string | null
  error: string | null
  warning: string | null
  /** The agent started without its prompt; kept so the user can paste it in themselves. */
  undeliveredPrompt: string | null
  /** The pane the launched agent runs in, for the notice's link to it. */
  opens: LaunchedAgentOpens | null
  /** Nothing started: the computer's Orca is too old to start an agent from a phone. */
  hostUpdate?: boolean
}

type StoredLaunchNotice = PrAiTriageLaunchNotice | { kind: 'waitingForDesktop' | 'launchFailed' }

const NO_LAUNCH_NOTICE: PrAiTriageLaunchNotice = {
  success: null,
  error: null,
  warning: null,
  undeliveredPrompt: null,
  opens: null
}

type Input = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  workspaceLabel: string | null
  hostCapabilities: readonly string[]
  hostStatusPending: boolean
  hostStatusReadable: boolean
}

export function useMobilePrAiTriage(input: Input) {
  const t = useMobileTranslation()
  const {
    client,
    connState,
    worktreeId,
    workspaceLabel,
    hostCapabilities,
    hostStatusPending,
    hostStatusReadable
  } = input
  const [busyKey, setBusyKey] = useState<PrAiTriageKey | null>(null)
  // Scope feedback by button so launches cannot display another action’s prompt-copy state.
  const [notices, setNotices] = useState<Partial<Record<PrAiTriageKey, StoredLaunchNotice>>>({})
  useRefusalExpiry(
    Object.values(notices).some(
      (notice) => 'kind' in notice && notice.kind === 'waitingForDesktop'
    ),
    connState === 'connected',
    () =>
      setNotices((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([, notice]) => !('kind' in notice && notice.kind === 'waitingForDesktop')
          )
        )
      )
  )
  // Lock synchronously because async busy state cannot stop same-frame double-tap launches.
  const inFlightRef = useRef(false)
  const availability: MobileAgentLaunchAvailability = resolveMobileAgentLaunchAvailability({
    hostCapabilities,
    statusPending: hostStatusPending,
    statusReadable: hostStatusReadable
  })

  const setNotice = useCallback((key: PrAiTriageKey, notice: StoredLaunchNotice) => {
    setNotices((current) => ({ ...current, [key]: notice }))
  }, [])

  const launch = useCallback(
    async (key: PrAiTriageKey, buildPrompt: () => string | Promise<string>): Promise<boolean> => {
      if (inFlightRef.current || busyKey !== null) {
        return false
      }
      if (!client || connState !== 'connected') {
        setNotice(key, { kind: 'waitingForDesktop' })
        triggerError()
        return false
      }
      inFlightRef.current = true
      setBusyKey(key)
      setNotice(key, NO_LAUNCH_NOTICE)
      triggerSelection()
      try {
        const prompt = await buildPrompt()
        const result = await launchAgentWithPrompt({
          client,
          hostCapabilities,
          worktreeId,
          prompt,
          ...TRIAGE_LAUNCH[key]
        })
        const notice = promptedLaunchNotice(result, workspaceLabel)
        if (!notice.succeeded) {
          triggerError()
        }
        setNotice(key, {
          success: notice.success,
          error: notice.error,
          hostUpdate: notice.hostUpdate,
          warning: notice.warning,
          undeliveredPrompt: notice.undeliveredPrompt,
          opens: notice.opens
        })
        return notice.succeeded
      } catch (err) {
        triggerError()
        setNotice(
          key,
          err instanceof Error
            ? { ...NO_LAUNCH_NOTICE, error: err.message }
            : { kind: 'launchFailed' }
        )
        return false
      } finally {
        inFlightRef.current = false
        setBusyKey(null)
      }
    },
    [busyKey, client, connState, hostCapabilities, setNotice, workspaceLabel, worktreeId]
  )

  return {
    availability,
    noticeFor: (key: PrAiTriageKey): PrAiTriageLaunchNotice => {
      const notice = notices[key] ?? NO_LAUNCH_NOTICE
      if (!('kind' in notice)) {
        return notice
      }
      return {
        ...NO_LAUNCH_NOTICE,
        error:
          notice.kind === 'waitingForDesktop'
            ? offlineRefusal()
            : t('session.usePrAiTriage.launchFailed', 'Failed to launch agent')
      }
    },
    isBusy: useCallback((key: PrAiTriageKey) => busyKey === key, [busyKey]),
    launch
  }
}

export type MobilePrAiTriage = ReturnType<typeof useMobilePrAiTriage>
