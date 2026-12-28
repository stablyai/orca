import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import {
  HEAVY_COMMAND_RUNTIME_CAPABILITY,
  type HeavyCommandPolicy,
  type HeavyCommandQueueStatus
} from '../../../../shared/host-workloads/heavy-command-types'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useSettingsHostContact } from '../settings/host-scope/use-settings-host-contact'
import { delayUnlessAborted } from '../../../../shared/concurrency/abort-aware-delay'
import { SettingsRow } from '../settings/form-controls/SettingsFormControls'
import { SearchableSetting } from '../settings/section-layout/SearchableSetting'
import { getHeavyCommandSearchKeywords } from '../settings/terminal/platform/terminal-advanced-platform-search'
import { Button } from '../ui/button'
import { HeavyCommandQueueView } from './HeavyCommandQueueView'
import { HeavyCommandPolicyForm } from './HeavyCommandPolicyForm'
import { useTranslate } from '@/i18n/use-translate'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import type { HostRoute } from '@/runtime/rpc/targets/runtime-client-target'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent,
  type HostIdentityFence
} from '@/runtime/rpc/environment-revisions/host-identity-fence'

function HeavyCommandHostPanel({
  scope,
  compact = false
}: {
  scope: SettingsHostScope
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const route = useMemo<HostRoute>(() => ({ target: scope.target, at: 'local' }), [scope.target])
  const [status, setStatus] = useState<HeavyCommandQueueStatus | null>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const request = useRef<AbortController | null>(null)
  const confirmed = useRef<HostIdentityFence | null>(null)
  const mutating = useRef(false)
  const mutationSerial = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    const fence = captureHostIdentityFence(route)
    request.current = controller
    confirmed.current = null
    mutationSerial.current += 1
    mutating.current = false
    setBusy(false)
    setStatus(undefined)
    setError(false)
    const refresh = async (): Promise<number | null> => {
      const generation = mutationSerial.current
      if (!scope.available || controller.signal.aborted || !isHostIdentityFenceCurrent(fence)) {
        return null
      }
      if (mutating.current) {
        return 2_000
      }
      try {
        const host = await callHostRoute<RuntimeStatus>(route, 'status.get', undefined, {
          signal: controller.signal,
          timeoutMs: 10_000
        })
        if (!host.capabilities?.includes(HEAVY_COMMAND_RUNTIME_CAPABILITY)) {
          if (
            !controller.signal.aborted &&
            isHostIdentityFenceCurrent(fence) &&
            !mutating.current &&
            generation === mutationSerial.current
          ) {
            setStatus(null)
          }
          return null
        }
        const value = await callHostRoute<HeavyCommandQueueStatus>(
          route,
          'heavyCommands.status',
          undefined,
          { signal: controller.signal, timeoutMs: 10_000 }
        )
        if (
          !controller.signal.aborted &&
          isHostIdentityFenceCurrent(fence) &&
          !mutating.current &&
          generation === mutationSerial.current
        ) {
          confirmed.current = fence
          setStatus(value)
          setError(false)
        }
        return value.jobs.length > 0 ? 2_000 : 15_000
      } catch {
        if (
          !controller.signal.aborted &&
          isHostIdentityFenceCurrent(fence) &&
          !mutating.current &&
          generation === mutationSerial.current
        ) {
          setError(true)
        }
        return !controller.signal.aborted && isHostIdentityFenceCurrent(fence) ? 15_000 : null
      }
    }
    void (async () => {
      for (;;) {
        const wait = await refresh()
        if (wait === null) {
          return
        }
        await delayUnlessAborted(wait, controller.signal)
      }
    })()
    return () => {
      controller.abort()
    }
  }, [route, scope.available, retry])

  const mutate = async (
    action: 'save' | 'bypass' | 'cancel',
    id?: string,
    policy?: HeavyCommandPolicy
  ): Promise<boolean> => {
    const controller = request.current
    const fence = confirmed.current
    if (
      !status ||
      !scope.available ||
      !controller ||
      controller.signal.aborted ||
      !fence ||
      !isHostIdentityFenceCurrent(fence) ||
      mutating.current
    ) {
      return false
    }
    mutating.current = true
    const generation = ++mutationSerial.current
    setBusy(true)
    setError(false)
    let saved = false
    try {
      const value =
        action === 'save'
          ? await callHostRoute<HeavyCommandQueueStatus>(
              route,
              'heavyCommands.configure',
              policy ?? status.policy,
              { signal: controller.signal, timeoutMs: 10_000 }
            )
          : await callHostRoute<HeavyCommandQueueStatus>(
              route,
              'heavyCommands.control',
              { id, action },
              { signal: controller.signal, timeoutMs: 10_000 }
            )
      if (!controller.signal.aborted && isHostIdentityFenceCurrent(fence)) {
        setStatus(value)
        setError(false)
        saved = true
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(true)
      }
    }
    if (generation === mutationSerial.current) {
      mutating.current = false
      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
    return saved
  }
  const content = (
    <>
      {!scope.available ? (
        <p className="text-xs text-muted-foreground">
          {t('heavyCommands.disconnected', 'Reconnect to view this host’s command queue.')}
        </p>
      ) : null}
      {scope.available && status === undefined && !error ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          {t('heavyCommands.loading', 'Loading command queue…')}
        </p>
      ) : null}
      {status === null ? (
        <p className="text-xs text-muted-foreground">
          {t('heavyCommands.unsupported', 'Update Orca on this host to manage heavy commands.')}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t('heavyCommands.failed', 'Couldn’t confirm this host’s queue.')}{' '}
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => setRetry((value) => value + 1)}
          >
            {t('heavyCommands.retry', 'Retry')}
          </Button>
        </p>
      ) : null}
      {status ? (
        <HeavyCommandQueueView
          status={status}
          busy={busy || error || !scope.available}
          onControl={(id, action) => void mutate(action, id)}
        />
      ) : null}
      {!compact && status ? (
        <HeavyCommandPolicyForm
          key={retry}
          value={status.policy}
          busy={busy}
          disabled={error || !scope.available}
          onSave={(policy) => mutate('save', undefined, policy)}
        />
      ) : null}
    </>
  )
  if (compact) {
    return (
      <div className="space-y-2 px-3 py-2">
        <p className="text-xs font-medium">
          {t('heavyCommands.localTitle', 'Heavy commands · this host')}
        </p>
        {content}
      </div>
    )
  }
  return (
    <SearchableSetting
      title={t('heavyCommands.title', 'Heavy commands')}
      description={t(
        'heavyCommands.description',
        'Share host resources between tests, builds and installs without limiting your agents.'
      )}
      keywords={getHeavyCommandSearchKeywords(t)}
    >
      <SettingsRow
        alignTop
        label={t('heavyCommands.title', 'Heavy commands')}
        description={t(
          'heavyCommands.description',
          'Share host resources between tests, builds and installs without limiting your agents.'
        )}
        control={<div className="w-full min-w-0 max-w-md space-y-2">{content}</div>}
      />
    </SearchableSetting>
  )
}

export function HeavyCommandPanel({
  scope,
  compact = false
}: {
  scope: SettingsHostScope
  compact?: boolean
}): React.JSX.Element {
  const contact = useSettingsHostContact(scope)
  return <HeavyCommandHostPanel key={contact.key} scope={contact.scope} compact={compact} />
}
