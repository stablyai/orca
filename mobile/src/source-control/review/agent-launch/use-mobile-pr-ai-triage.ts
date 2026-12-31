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
import { useLastShownData } from '../../../query/use-last-shown-data'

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

type StoredLaunchNotice =
  | PrAiTriageLaunchNotice
  | { kind: 'launching' | 'waitingForDesktop' | 'launchFailed' }

const MAX_STORED_NOTICES = 20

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
  branch: string | null
  /** The PR on screen, null until it loads. */
  prResource: string | null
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
    branch,
    prResource
  } = input
  // A launch made before the PR loads belongs to the branch, so it still counts once the PR is known.
  // A failed status read or a rebase names no branch; the launch still belongs to the last one.
  const branchScope =
    useLastShownData(branch ? `${worktreeId}\0${branch}\0` : undefined, worktreeId) ??
    `${worktreeId}\0\0`
  const prScope =
    useLastShownData(
      branch ? `${worktreeId}\0${branch}\0${prResource ?? ''}` : undefined,
      worktreeId
    ) ?? branchScope
  // Scope feedback by PR and button so launches cannot display another PR's or action's prompt-copy state.
  const [notices, setNotices] = useState<Readonly<Record<string, StoredLaunchNotice>>>({})
  useRefusalExpiry(Object.values(notices).some(isWaitingNotice), connState === 'connected', () =>
    setNotices((current) =>
      Object.fromEntries(Object.entries(current).filter(([, notice]) => !isWaitingNotice(notice)))
    )
  )
  // Lock synchronously because async busy state cannot stop same-frame double-tap launches.
  const inFlightRef = useRef(new Set<string>())
  const availability: MobileAgentLaunchAvailability = resolveMobileAgentLaunchAvailability({
    hostCapabilities,
    statusPending: hostStatusPending,
    statusReadable: hostStatusReadable
  })

  const setNotice = useCallback((scope: string, key: PrAiTriageKey, notice: StoredLaunchNotice) => {
    const id = `${scope}\0${key}`
    setNotices((current) =>
      Object.fromEntries(
        [...Object.entries(current).filter(([other]) => other !== id), [id, notice] as const].slice(
          -MAX_STORED_NOTICES
        )
      )
    )
  }, [])

  const launch = useCallback(
    async (key: PrAiTriageKey, buildPrompt: () => string | Promise<string>): Promise<boolean> => {
      const inFlight = inFlightRef.current
      if (inFlight.has(prScope) || inFlight.has(branchScope)) {
        return false
      }
      if (!client || connState !== 'connected') {
        setNotice(prScope, key, { kind: 'waitingForDesktop' })
        triggerError()
        return false
      }
      inFlight.add(prScope)
      setNotice(prScope, key, { kind: 'launching' })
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
        setNotice(prScope, key, {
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
          prScope,
          key,
          err instanceof Error
            ? { ...NO_LAUNCH_NOTICE, error: err.message }
            : { kind: 'launchFailed' }
        )
        return false
      } finally {
        inFlight.delete(prScope)
      }
    },
    [
      branchScope,
      client,
      connState,
      hostCapabilities,
      prScope,
      setNotice,
      workspaceLabel,
      worktreeId
    ]
  )

  const storedNotice = (key: PrAiTriageKey): StoredLaunchNotice =>
    notices[`${prScope}\0${key}`] ?? notices[`${branchScope}\0${key}`] ?? NO_LAUNCH_NOTICE

  return {
    availability,
    noticeFor: (key: PrAiTriageKey): PrAiTriageLaunchNotice => {
      const notice = storedNotice(key)
      if (!('kind' in notice)) {
        return notice
      }
      if (notice.kind === 'launching') {
        return NO_LAUNCH_NOTICE
      }
      return {
        ...NO_LAUNCH_NOTICE,
        error:
          notice.kind === 'waitingForDesktop'
            ? offlineRefusal()
            : t('session.usePrAiTriage.launchFailed', 'Failed to launch agent')
      }
    },
    isBusy: (key: PrAiTriageKey): boolean => {
      const notice = storedNotice(key)
      return 'kind' in notice && notice.kind === 'launching'
    },
    launch
  }
}

export type MobilePrAiTriage = ReturnType<typeof useMobilePrAiTriage>
