import { useCallback, useEffect, useRef, useState } from 'react'
import { connectorHostCall } from '@/lib/bot-connector-host-calls'
import { imessageState } from '@/lib/bot-imessage-state'
import { readBotHostStatus } from '@/lib/bot-host-status'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { IMessageAction } from '../../../../../shared/rpc-contract/bots-connector-setup-params'
import type { IMessageSetupView } from '../../../../../shared/connector-imessage-contract'

type Action<T = IMessageAction> = T extends IMessageAction ? Omit<T, 'botId'> : never
export function useIMessageSetup({ hostId, id }: Bot) {
  const [host, setHost] = useState('')
  const local = hostId === LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const [view, setView] = useState<IMessageSetupView | undefined>(() =>
    imessageState.read(hostId)?.botId === id ? { step: local ? 'connected' : 'local' } : undefined
  )
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const request = useCallback(
    (action: Action) =>
      connectorHostCall<'bots.imessage.setup', IMessageSetupView>(
        hostId,
        'bots.imessage.setup',
        { ...action, botId: id },
        75000
      ),
    [hostId, id]
  )
  const send = useCallback(
    async (action: Action) => {
      if (!local) {
        setView({ step: 'local' })
        return
      }
      const n = ++seq.current
      setBusy(true)
      const response = await request(action)
      if (n !== seq.current) {
        return
      }
      setBusy(false)
      setError(!response.ok)
      if (response.ok && response.value.step !== 'waiting') {
        if (response.value.step === 'connected' || action.action === 'disconnect') {
          void imessageState.refresh(hostId)
        }
        setView(response.value)
      }
      return response.ok
    },
    [local, request, hostId]
  )
  useEffect(() => {
    let live = true
    void readBotHostStatus(hostId)
      .then((status) => {
        if (live) {
          setHost(status?.machineName ?? '')
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [hostId])
  const checking = view?.step === 'access' || view?.step === 'missing-chat'
  useEffect(() => {
    if (!checking || busy) {
      return
    }
    const refresh = () => void send({ action: 'check' })
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [checking, busy, send])
  const token = view?.step === 'claim' ? view.token : null
  useEffect(() => {
    if (!token || busy || error) {
      return
    }
    const timer = setTimeout(() => void send({ action: 'poll', token }), 2000)
    return () => clearTimeout(timer)
  }, [token, busy, error, send])
  useEffect(
    () => () => {
      if (token) {
        void request({ action: 'cancel', token })
      }
    },
    [token, request]
  )
  return { view, host, busy, error, send }
}
