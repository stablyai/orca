// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useBotItemLinkContext } from '@/components/bots/items/bot-item-links-background'
import type { NativeChatFileLinkContext } from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { ActivityInboxBotItemPopoverFrame } from './ActivityInboxBotItemPopover'

afterEach(cleanup)

const BOT_CONTEXT: NativeChatFileLinkContext = {
  worktreeId: 'folder:bot',
  worktreePath: '/bots/chief',
  runtimeEnvironmentId: null
}

function LinkPlacement(): React.JSX.Element {
  const context = useBotItemLinkContext(BOT_CONTEXT)
  return (
    <span data-testid="placement">
      {context?.openWebLinksInBackground ? 'background' : 'front'}
    </span>
  )
}

const noop = (): void => {}

it('the Activity item popover marks its item links to open in the background', () => {
  render(
    <ActivityInboxBotItemPopoverFrame
      bot={fixtureCos}
      itemTitle="Item"
      open
      onOpenChange={noop}
      onOpenInBot={noop}
      renderAnchor={(_controlsId, anchorRef) => <div ref={anchorRef} />}
    >
      {() => <LinkPlacement />}
    </ActivityInboxBotItemPopoverFrame>
  )

  expect(screen.getByTestId('placement').textContent).toBe('background')
})

it("the bot's own item page keeps opening links in front", () => {
  render(<LinkPlacement />)

  expect(screen.getByTestId('placement').textContent).toBe('front')
})
