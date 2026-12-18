import { expect, it } from 'vitest'
import {
  HOST_SESSION_ROUTE,
  navigateToHostStackRoute,
  type HostStackRootNavigation
} from './host-stack-navigation'
import { liveItemPaneKey } from '../session/tabs/notification-pane-tab'

it('retains the source entry even when the target workspace is the item workspace', () => {
  const params = { hostId: 'host', worktreeId: 'workspace' }
  const source = { key: 'item', name: HOST_SESSION_ROUTE, params }
  const actions: string[] = []
  const navigation: HostStackRootNavigation = {
    getState: () => ({ routes: [{ name: 'h', state: { key: 'stack', routes: [source] } }] }),
    dispatch: (action) => actions.push(action.type),
    addListener: () => () => {}
  }
  const open = (paneKey: string) =>
    navigateToHostStackRoute(
      navigation,
      { push() {}, replace() {} },
      'host',
      { name: HOST_SESSION_ROUTE, params: { ...params, paneKey } },
      true
    )
  open(liveItemPaneKey('chat'))
  open('worker')
  expect(actions).toEqual(['PUSH', 'SET_PARAMS'])
})
