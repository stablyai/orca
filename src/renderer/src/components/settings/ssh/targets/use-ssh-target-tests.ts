import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { useAppStore } from '@/store/index'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { isConnectingSshStatus } from '../../../../ssh/ssh-connection-recoverability'
import { formatSshUserFacingError } from './ssh-user-facing-error'
import { appStoreActions } from '@/store/actions'

type TestOutcome = { ok: true } | { ok: false; message: string }

// Cap concurrent SSH sessions so Select All cannot dial the entire config at once.
const BULK_TEST_CONCURRENCY = 4
const TEST_SUCCESS_MS = 3500

export function useSshTargetTests(): {
  testingIds: ReadonlySet<string>
  /** Hosts whose own test just passed; kept here because filtering or scrolling unmounts a row. */
  passedIds: ReadonlySet<string>
  /** Must stay mounted while rows come and go, so a pass is always announced. */
  passedStatusRegion: React.JSX.Element
  testOne: (targetId: string) => Promise<void>
  testMany: (targets: readonly SshTarget[]) => Promise<void>
  bulkTesting: boolean
} {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [testingIds, setTestingIds] = useState<ReadonlySet<string>>(new Set())
  const [bulkTesting, setBulkTesting] = useState(false)
  const [passedIds, setPassedIds] = useState<ReadonlySet<string>>(new Set())
  const passedTimersRef = useRef(new Map<string, number>())
  const {
    announce,
    clear: clearAnnouncement,
    statusRegion: passedStatusRegion
  } = useStatusAnnouncement(TEST_SUCCESS_MS)

  useEffect(() => {
    const timers = passedTimersRef.current
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [])

  const clearPassed = (targetId: string): void => {
    window.clearTimeout(passedTimersRef.current.get(targetId))
    passedTimersRef.current.delete(targetId)
    setPassedIds((prev) =>
      prev.has(targetId) ? new Set([...prev].filter((id) => id !== targetId)) : prev
    )
  }

  const showPassed = (targetId: string): void => {
    clearPassed(targetId)
    setPassedIds((prev) => new Set(prev).add(targetId))
    passedTimersRef.current.set(
      targetId,
      window.setTimeout(() => clearPassed(targetId), TEST_SUCCESS_MS)
    )
    announce(t('auto.components.settings.SshPane.81d08bcddf', 'Connection successful'))
  }

  const setTesting = (ids: readonly string[], testing: boolean): void => {
    if (!mountedRef.current) {
      return
    }
    setTestingIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (testing) {
          next.add(id)
        } else {
          next.delete(id)
        }
      }
      return next
    })
  }

  const runTest = async (targetId: string): Promise<TestOutcome> => {
    setTesting([targetId], true)
    clearPassed(targetId)
    try {
      const result = await window.api.ssh.testConnection({ targetId })
      recordFeatureInteraction('ssh')
      return result.success
        ? { ok: true }
        : {
            ok: false,
            message:
              result.error ??
              t('auto.components.settings.SshPane.0cda732f43', 'Connection test failed')
          }
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? formatSshUserFacingError(err.message)
            : t('auto.components.settings.SshPane.68c13b4589', 'Test failed')
      }
    } finally {
      setTesting([targetId], false)
    }
  }

  const testOne = async (targetId: string): Promise<void> => {
    clearAnnouncement()
    const outcome = await runTest(targetId)
    if (!mountedRef.current) {
      return
    }
    if (outcome.ok) {
      showPassed(targetId)
    } else {
      toast.error(outcome.message)
    }
  }

  const testMany = async (targets: readonly SshTarget[]): Promise<void> => {
    if (bulkTesting) {
      return
    }
    // Connected/connecting hosts have nothing to test, matching the row action.
    const states = useAppStore.getState().sshConnectionStates
    const isLive = (target: SshTarget): boolean => {
      const status = states.get(target.id)?.status ?? 'disconnected'
      return status === 'connected' || isConnectingSshStatus(status)
    }
    const skippedConnected = targets.filter(isLive).length
    const queue = targets.filter((target) => !isLive(target) && !testingIds.has(target.id))
    setBulkTesting(true)
    const failed: { label: string; message: string }[] = []
    let passed = 0
    const worker = async (): Promise<void> => {
      for (let target = queue.shift(); target; target = queue.shift()) {
        const outcome = await runTest(target.id)
        if (outcome.ok) {
          passed += 1
        } else {
          failed.push({ label: target.label, message: outcome.message })
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: BULK_TEST_CONCURRENCY }, worker))
    } finally {
      if (mountedRef.current) {
        setBulkTesting(false)
      }
    }
    if (!mountedRef.current || passed + failed.length + skippedConnected === 0) {
      return
    }
    const title = [
      passed > 0
        ? t('auto.components.settings.sshBulkTest.passed', '{{count}} reachable', {
            count: passed
          })
        : null,
      failed.length > 0
        ? t('auto.components.settings.sshBulkTest.failed', '{{count}} failed', {
            count: failed.length
          })
        : null,
      skippedConnected > 0
        ? t(
            'auto.components.settings.sshBulkTest.alreadyConnected',
            '{{count}} already connected',
            { count: skippedConnected }
          )
        : null
    ]
      .filter((part): part is string => part !== null)
      .join(' · ')
    const description = failed.map(({ label, message }) => `${label}: ${message}`).join(' ')
    if (failed.length === 0) {
      toast.success(title)
    } else if (passed === 0) {
      toast.error(title, { description })
    } else {
      toast(title, { description })
    }
  }

  return { testingIds, passedIds, passedStatusRegion, testOne, testMany, bulkTesting }
}
