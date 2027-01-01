import { useCallback, useEffect, useRef, useState } from 'react'
import type { AntigravityChatMethodState } from '../../../../../../src/shared/rpc-contract/accounts/antigravity-accounts-params'
import { antigravityChatMethod } from '../../../../accounts/provider-account-operations'
import { ListGroup, ListRow, SectionHeader } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

export type AntigravityChatHost = { client: RpcClient; hostId: string }

type Method = NonNullable<AntigravityChatMethodState>['method']

// A picker can unmount while the host is still committing a switch.
type Request = Promise<AntigravityChatMethodState>
const switches = new Map<string, { client: RpcClient; task: Request }>()

async function requestMethod(host: AntigravityChatHost, method?: Method): Request {
  const { client, hostId } = host
  const pending = switches.get(hostId)
  if (pending) {
    if (pending.client === client) {
      return pending.task
    }
    // A replacement client needs its own read, even if the previous connection failed.
    await pending.task.catch(() => null)
    return requestMethod(host, method)
  }
  const task = antigravityChatMethod
    .request(client, method ? { method } : {}, {
      timeoutMs: 20_000
    })
    .then(antigravityChatMethod.interpret)
  if (!method) {
    return task
  }
  switches.set(hostId, { client, task })
  try {
    return await task
  } finally {
    switches.delete(hostId)
  }
}

export function MobileAntigravityChatMethod({
  host: { client, hostId },
  disabled
}: {
  host: AntigravityChatHost
  disabled: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [result, setResult] = useState<{
    client: RpcClient
    state: AntigravityChatMethodState
    error: string | null
  } | null>(null)
  const [pending, setPending] = useState(false)
  const active = useRef<Request | null>(null)
  const request = useCallback(
    async (method?: Method) => {
      if (active.current) {
        return
      }
      const task = requestMethod({ client, hostId }, method)
      active.current = task
      setPending(true)
      const next = await task.then(
        (state) => ({ client, state, error: null }),
        (cause: unknown) => ({
          client,
          state: null,
          error: cause instanceof Error ? cause.message : ''
        })
      )
      if (active.current === task) {
        active.current = null
        setResult((previous) =>
          next.error !== null && previous?.client === client
            ? { ...next, state: previous.state }
            : next
        )
        setPending(false)
      }
    },
    [client, hostId]
  )

  useEffect(() => {
    void request()
    return () => {
      active.current = null
    }
  }, [request])

  const state = result?.client === client ? result.state : null
  const error = result?.client === client ? result.error : null
  const failed = error !== null
  if (!state && !failed) {
    return null
  }

  const unavailable = t('chat.sessionOptionPickers.methodUnavailable', 'Unavailable on this host')
  return (
    <>
      <SectionHeader
        wrapTitle
        title={
          pending
            ? t('chat.sessionOptionPickers.applying', 'Applying…')
            : t(
                'chat.sessionOptionPickers.signInScope',
                'Sign-in for all Antigravity chats on this host'
              )
        }
      />
      <ListGroup>
        {failed ? (
          <ListRow
            title={t(
              'chat.sessionOptionPickers.retrySignInMethod',
              'Couldn’t confirm sign-in method. Tap to retry.'
            )}
            subtitle={error || undefined}
            wrapTitle
            disabled={pending}
            onPress={() => void request()}
          />
        ) : null}
        {state ? (
          <ListRow
            title={
              state.gateway
                ? t('chat.sessionOptionPickers.gateway', 'Configured gateway')
                : t('chat.sessionOptionPickers.googleAccount', 'Google account')
            }
            subtitle={state.google ? undefined : unavailable}
            selected={state.method === 'oauth-personal'}
            disabled={disabled || pending || failed || !state.google}
            onPress={() => {
              if (state.method !== 'oauth-personal') {
                void request('oauth-personal')
              }
            }}
          />
        ) : null}
        {state ? (
          <ListRow
            title={t('chat.sessionOptionPickers.geminiApiKey', 'Gemini API key')}
            subtitle={state.apiKey ? undefined : unavailable}
            selected={state.method === 'gemini-api-key'}
            disabled={disabled || pending || failed || !state.apiKey}
            onPress={() => {
              if (state.method !== 'gemini-api-key') {
                void request('gemini-api-key')
              }
            }}
          />
        ) : null}
      </ListGroup>
    </>
  )
}
