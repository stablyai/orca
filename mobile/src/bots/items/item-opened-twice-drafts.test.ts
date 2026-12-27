// One item can be open on two pages at once (item > its chat > the item again): the covered page must
// not keep an old copy of an unsent answer or comment, which would overwrite or resend it on Back.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { RouteShownContext } from '../../navigation/route-shown'
import {
  useMobileNativeChatAskAnswers,
  type MobileNativeChatAskDraft
} from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'
import {
  botItemCommentDrafts,
  useBotItemCommentDraft,
  writeBotItemCommentDraft
} from './bot-item-comment-drafts'

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  botItemCommentDrafts.clear()
})

it('shows the comment another page of the item changed, then sent', () => {
  const shown: string[] = []
  const Box = ({ page }: { page: number }): null => {
    shown[page] = useBotItemCommentDraft('host\0item')
    return null
  }
  writeBotItemCommentDraft('host\0item', 'A')
  act(() => {
    renderer = create(
      createElement('div', null, createElement(Box, { page: 0 }), createElement(Box, { page: 1 }))
    )
  })
  act(() => writeBotItemCommentDraft('host\0item', 'AB'))
  expect(shown).toEqual(['AB', 'AB'])
  act(() => writeBotItemCommentDraft('host\0item', ''))
  expect(shown).toEqual(['', ''])
})

it('takes the answers another page of the item kept, before the covered card is edited again', () => {
  let saved: Readonly<Record<string, MobileNativeChatAskDraft>> = {
    first: { picks: [], other: 'A' },
    second: { picks: [], other: '' }
  }
  const drafts = {
    get saved() {
      return saved
    },
    onChange: (next: Record<string, MobileNativeChatAskDraft>) => {
      saved = next
    }
  }
  const prompt = {
    questions: ['first', 'second'].map((question) => ({
      question,
      multiSelect: false,
      options: []
    }))
  }
  let card: ReturnType<typeof useMobileNativeChatAskAnswers> | undefined
  const Card = (): null => {
    card = useMobileNativeChatAskAnswers(prompt, undefined, ['first', 'second'], drafts)
    return null
  }
  const show = (visible: boolean): void => {
    act(() => {
      const page = createElement(
        RouteShownContext.Provider,
        { value: visible },
        createElement(Card)
      )
      if (renderer) {
        renderer.update(page)
      } else {
        renderer = create(page)
      }
    })
  }
  show(true)
  show(false)
  saved = { first: { picks: [], other: 'AB' }, second: { picks: [], other: '' } }
  show(true)
  expect(card![1][0]).toEqual(['AB', ''])
  act(() => void card![2].setOther(1, 'C'))
  expect(saved).toEqual({ first: { picks: [], other: 'AB' }, second: { picks: [], other: 'C' } })
})
