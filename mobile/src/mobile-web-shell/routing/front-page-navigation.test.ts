// A bot's delete can end while a workspace opened by a notification covers the bot's page. That page still
// thinks it is in front and asks for the computer's list, which would close the workspace on top.
import { expect, it } from 'vitest'
import { frontPageNavigation } from './front-page-navigation'
import { nativeStackReturn } from './native-stack-return'

const list = { key: 'list', name: 'h/[hostId]/index', params: { hostId: 'mac' } }
const session = (worktreeId: string) => ({
  key: worktreeId,
  name: 'h/[hostId]/session/[worktreeId]',
  params: { hostId: 'mac', worktreeId }
})

/** The app's stack after `asker`'s page asks for the list, and then to go back. */
function stackAfter(asker: string, ...opened: string[]): string[] {
  const state = { key: 'stack', routes: [list, ...opened.map(session)] }
  const pop = (count: number) => void state.routes.splice(-count)
  const page = frontPageNavigation({
    isFocused: () => state.routes.at(-1)?.key === asker,
    open: (href) => {
      const onStack = nativeStackReturn(state, href)
      if (onStack !== null && onStack !== 'current') {
        pop(onStack.count)
      }
    },
    back: () => {
      pop(1)
      return 'popped'
    }
  })
  page.onNavigate('/h/mac', false)
  page.onNavigateBack()
  return state.routes.map(({ key }) => key)
}

it('leaves the workspace on top alone when the page under it asks', () => {
  expect(stackAfter('scout', 'scout', 'other')).toEqual(['list', 'scout', 'other'])
})

it('opens the list for the page in front', () => {
  expect(stackAfter('scout', 'scout')).toEqual(['list'])
})
