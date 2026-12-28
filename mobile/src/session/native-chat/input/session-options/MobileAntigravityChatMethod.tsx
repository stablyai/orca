import { useCallback, useEffect, useRef, useState } from 'react'
import type { AntigravityChatMethodState } from '../../../../../../src/shared/rpc-contract/accounts/antigravity-accounts-params'
import { antigravityChatMethod } from '../../../../accounts/provider-account-operations'
import { ListGroup, ListRow, SectionHeader } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

export type AntigravityChatHost = { client: RpcClient; hostId: string }

export function MobileAntigravityChatMethod({
  host: { client },
  disabled
}: {
  host: AntigravityChatHost
  disabled: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [state, setState] = useState<AntigravityChatMethodState>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const request = useCallback(
    async (method?: NonNullable<AntigravityChatMethodState>['method']) => {
      if (inFlight.current) {
        return
      }
      inFlight.current = true
      setPending(true)
      setFailed(false)
      try {
        const reply = await antigravityChatMethod.request(client, method ? { method } : {}, {
          timeoutMs: 20_000
        })
        setState(antigravityChatMethod.interpret(reply))
      } catch {
        setState(null)
        setFailed(true)
      } finally {
        inFlight.current = false
        setPending(false)
      }
    },
    [client]
  )

  useEffect(() => {
    void request()
  }, [request])

  if (!state && !failed) {
    return null
  }

  const unavailable = t('chat.sessionOptionPickers.notDetected', 'Not detected on this host')
  return (
    <>
      <SectionHeader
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
            wrapTitle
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
            disabled={disabled || pending || !state.google}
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
            disabled={disabled || pending || !state.apiKey}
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
