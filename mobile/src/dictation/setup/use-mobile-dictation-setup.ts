import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import { useDictationSetupPoller } from '../use-dictation-setup-poller'
import {
  DictationHostUpdateError,
  dictationModelRowAction,
  downloadDictationModel,
  fetchDictationSetup,
  isModelInFlight,
  modelPolling,
  setDictationConfig,
  type MobileSpeechModel,
  type MobileSpeechSetup
} from '../mobile-dictation-setup'
import type { DictationSetupError } from './dictation-setup-error'
const POLL_INTERVAL_MS = 1500

type ActionFailure = {
  error: DictationSetupError
  confirmed: (next: MobileSpeechSetup) => boolean
}

// Keep failed changes through read errors and show the most recent one still missing on the host.
function currentError(
  errors: Map<string, ActionFailure>,
  next?: MobileSpeechSetup
): DictationSetupError | null {
  let latest: DictationSetupError | null = null
  for (const [key, failure] of errors) {
    if (next && failure.confirmed(next)) {
      errors.delete(key)
    } else {
      latest = failure.error
    }
  }
  return latest
}

function newSetupRequests(client: RpcClient | null = null) {
  return {
    client,
    errors: new Map<string, ActionFailure>(),
    revision: 0,
    modelRevision: 0,
    pending: 0,
    reread: false
  }
}

export function useMobileDictationSetup(
  visible: boolean,
  client: RpcClient | null,
  onReady?: (selection: MobileSpeechSetup) => void
) {
  const [received, setReceived] = useState(false)
  const [setup, setSetup] = useState<MobileSpeechSetup | null>(null)
  const [error, setError] = useState<DictationSetupError | null>(
    visible && !client ? { kind: 'load' } : null
  )
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const requests = useRef(newSetupRequests())
  const closed = useRef<ReturnType<typeof newSetupRequests> | null>(null)
  const tasks = useRef(new Map<string, symbol>())

  const [last, setLast] = useState({ visible, client })
  if (last.visible !== visible || last.client !== client) {
    setLast({ visible, client })
    setReceived(false)
    if (client !== last.client) {
      setSetup(null)
      setBusy(new Set())
    }
    if (visible) {
      setError(client ? null : { kind: 'load' })
    }
  }

  // Reopening a sheet does not cancel the computer's pending actions.
  useLayoutEffect(() => {
    const active = tasks.current
    return () => {
      active.clear()
      closed.current = null
      requests.current = newSetupRequests()
    }
  }, [client])

  useLayoutEffect(() => {
    closed.current = visible ? null : requests.current
    requests.current = newSetupRequests(visible ? client : null)
  }, [visible, client])

  const refresh = useCallback(async () => {
    if (!client) {
      return false
    }
    const opening = requests.current
    const { revision, pending } = opening
    opening.reread ||= pending > 0
    const outdated = () =>
      opening !== requests.current || revision !== opening.revision || pending !== opening.pending
    try {
      const next = await fetchDictationSetup(client)
      if (outdated()) {
        return undefined
      }
      setSetup(next)
      setReceived(true)
      setError(currentError(opening.errors, next))
      return modelPolling(next.models)
    } catch (err) {
      if (outdated()) {
        return undefined
      }
      setError(
        err instanceof DictationHostUpdateError
          ? { kind: 'host-update' }
          : err instanceof Error
            ? { message: err.message }
            : { kind: 'load' }
      )
      return undefined
    }
  }, [client])

  const polling = setup?.models.some(isModelInFlight) ?? false
  const refreshSetup = useDictationSetupPoller({
    visible: visible && client !== null,
    polling,
    refresh,
    intervalMs: POLL_INTERVAL_MS
  })

  function beginAction(id: string) {
    const active = tasks.current
    const token = Symbol()
    active.set(id, token)
    setBusy(new Set(active.keys()))
    triggerSelection()
    const current = () => active.get(id) === token
    return {
      current,
      finish() {
        if (current()) {
          active.delete(id)
          setBusy(new Set(active.keys()))
        }
      }
    }
  }

  async function handleDownload(model: MobileSpeechModel) {
    if (!client) {
      return
    }
    const opening = requests.current
    const { id } = model
    const task = beginAction(id)
    const key = `download:${id}`
    opening.errors.delete(key)
    setError(currentError(opening.errors))
    try {
      await downloadDictationModel(client, model.id)
      if (requests.current.client === client) {
        await refreshSetup()
      }
    } catch (err) {
      if (opening === requests.current && task.current()) {
        triggerError()
        opening.errors.set(key, {
          error: err instanceof Error ? { message: err.message } : { kind: 'download' },
          confirmed(next) {
            const row = next.models.find((row) => row.id === id)
            return !row || dictationModelRowAction(row, next.selectedModelId) !== 'download'
          }
        })
        setError(currentError(opening.errors))
      }
      // A dropped reply can still leave a download running on the computer.
      if (requests.current.client === client) {
        void refreshSetup()
      }
    } finally {
      task.finish()
    }
  }

  async function changeConfig(enabled: boolean, modelId?: string) {
    if (!client) {
      return
    }
    const opening = requests.current
    const revision = ++opening.revision
    opening.pending++
    const task = modelId ? beginAction(modelId) : null
    opening.errors.delete('enabled')
    if (task) {
      opening.errors.delete('model')
      opening.modelRevision = revision
    }
    setError(currentError(opening.errors))
    try {
      const next = await setDictationConfig(client, modelId ? { enabled, modelId } : { enabled })
      if (opening === requests.current && opening.revision === revision) {
        setSetup(next)
        setReceived(true)
        setError(currentError(opening.errors, next))
        if (modelId) {
          onReady?.(next)
        }
      } else if (opening === closed.current && opening.revision === revision) {
        // Keep the confirmed value for a slow reopen without dismissing a newer sheet.
        setSetup(next)
      }
    } catch (err) {
      if (
        opening === requests.current &&
        (modelId ? opening.modelRevision : opening.revision) === revision
      ) {
        opening.reread = true
        const kind = modelId ? 'select' : 'update'
        const error: DictationSetupError =
          err instanceof Error ? { message: err.message } : { kind }
        if (modelId) {
          triggerError()
          opening.errors.set('model', {
            error,
            confirmed: (next) => next.selectedModelId === modelId
          })
        }
        if (opening.revision === revision) {
          opening.errors.set('enabled', {
            error,
            confirmed: (next) => next.enabled === enabled
          })
        }
        setError(currentError(opening.errors))
      }
    } finally {
      task?.finish()
      opening.pending--
      if (opening !== requests.current) {
        if (requests.current.client === client) {
          void refreshSetup()
        }
      } else {
        // Replies can arrive out of order. Reconcile once after overlapping changes settle.
        opening.reread ||= revision !== opening.revision
        if (!opening.pending && opening.reread) {
          opening.reread = false
          void refreshSetup()
        }
      }
    }
  }

  return { setup, received, error, busy, changeConfig, handleDownload }
}
