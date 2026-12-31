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
  /** The PR on screen; a switch leaves the last PR's launch feedback behind. */
  scopeKey: string
}

function isWaitingNotice(notice: StoredLaunchNotice): boolean {
  return 'kind' in notice && notice.kind === 'waitingForDesktop'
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
    hostStatusReadable,
    scopeKey
  } = input
  const [busy, setBusy] = useState<{ scopeKey: string; key: PrAiTriageKey } | null>(null)
  const busyKey = busy?.scopeKey === scopeKey ? busy.key : null
  // Scope feedback by PR and button so launches cannot display another PR's or action's prompt-copy state.
  const [notices, setNotices] = useState<Readonly<Record<string, StoredLaunchNotice>>>({})
  useRefusalExpiry(Object.values(notices).some(isWaitingNotice), connState === 'connected', () =>
    setNotices((current) =>
      Object.fromEntries(Object.entries(current).filter(([, notice]) => !isWaitingNotice(notice)))
    )
  )
  // Lock synchronously because async busy state cannot stop same-frame double-tap launches.
  const inFlightRef = useRef(false)
  const availability: MobileAgentLaunchAvailability = resolveMobileAgentLaunchAvailability({
    hostCapabilities,
    statusPending: hostStatusPending,
    statusReadable: hostStatusReadable
  })

  const setNotice = useCallback((scope: string, key: PrAiTriageKey, notice: StoredLaunchNotice) => {
    setNotices((current) => ({ ...current, [`${scope}\0${key}`]: notice }))
  }, [])

  const launch = useCallback(
    async (key: PrAiTriageKey, buildPrompt: () => string | Promise<string>): Promise<boolean> => {
      if (inFlightRef.current || busyKey !== null) {
        return false
      }
      const scope = scopeKey
      if (!client || connState !== 'connected') {
        setNotice(scope, key, { kind: 'waitingForDesktop' })
        triggerError()
        return false
      }
      inFlightRef.current = true
      setBusy({ scopeKey: scope, key })
      setNotice(scope, key, NO_LAUNCH_NOTICE)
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
        setNotice(scope, key, {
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
          scope,
          key,
          err instanceof Error
            ? { ...NO_LAUNCH_NOTICE, error: err.message }
            : { kind: 'launchFailed' }
        )
        return false
      } finally {
        inFlightRef.current = false
        setBusy((current) => (current?.scopeKey === scope && current.key === key ? null : current))
      }
    },
    [busyKey, client, connState, hostCapabilities, scopeKey, setNotice, workspaceLabel, worktreeId]
  )

  return {
    availability,
    noticeFor: (key: PrAiTriageKey): PrAiTriageLaunchNotice => {
      const notice = notices[`${scopeKey}\0${key}`] ?? NO_LAUNCH_NOTICE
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
    isBusy: useCallback(
      (key: PrAiTriageKey) => busy?.scopeKey === scopeKey && busy.key === key,
      [busy, scopeKey]
    ),
    launch
  }
}

export type MobilePrAiTriage = ReturnType<typeof useMobilePrAiTriage>
