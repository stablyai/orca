import { useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { structuredAgentSessionSeedCatalog } from '../../../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionRecord } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { useMobileHostModelCatalogUpgrade } from './use-mobile-host-model-catalog-upgrade'

it.each([
  ['claude', false],
  ['codex', false],
  ['claude', true],
  ['codex', true]
] as const)(
  'keeps %s listing demand across phone tab and fence changes (initially hidden %s)',
  async (agent, hidden) => {
    const client = createFakeRpcClient()
    const optionCatalog = structuredAgentSessionSeedCatalog(agent)!
    let demand = () => {}
    const noop = () => {}
    function Chat({
      fence,
      enabled = true,
      newLaunch = false
    }: {
      fence: number
      enabled?: boolean
      newLaunch?: boolean
    }) {
      demand = useMobileHostModelCatalogUpgrade({
        agent,
        client,
        optionCatalog,
        sessionId: newLaunch ? 'launch' : 'chat',
        newLaunch,
        enabled,
        fence,
        activeOptionRecordRef: useRef(createStructuredAgentSessionOptionRecord(agent)),
        receiveCatalog: noop,
        updateOptionState: noop
      })
      return null
    }
    let renderer: ReactTestRenderer | undefined
    try {
      await act(async () => {
        renderer = create(<Chat fence={1} enabled={!hidden} />)
      })
      await act(async () => renderer?.update(<Chat fence={2} />))
      await act(async () => renderer?.update(<Chat fence={2} enabled={false} />))
      await act(async () => renderer?.update(<Chat fence={2} />))
      await act(async () => renderer?.unmount())
      await act(async () => {
        renderer = create(<Chat fence={2} />)
      })
      await act(async () => {
        for (const request of client.requests) {
          request.resolve(rpcSuccess('reply', { origin: 'unknown', listingInProgress: true }))
        }
      })
      await act(async () => demand())
      await act(async () => renderer?.update(<Chat fence={1} enabled={false} newLaunch />))
      await act(async () => renderer?.update(<Chat fence={1} newLaunch />))
      const params = { agent, sessionId: 'chat' }
      const passive = { ...params, savedOnly: true }
      expect(client.requests.map((request) => request.args[1])).toEqual([
        ...(!hidden ? [params] : []),
        passive,
        passive,
        passive,
        params,
        { agent, sessionId: 'launch' }
      ])
    } finally {
      await act(async () => renderer?.unmount())
    }
  }
)
