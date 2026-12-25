// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { BotChatOrigin } from '../../../../../shared/bots/bot-chat-tree'
import { BotChatStatusSlot, useBotChatLabel } from './BotChatOriginIcon'

afterEach(cleanup)

function LabelProbe({ origin }: { origin: BotChatOrigin }) {
  const label = useBotChatLabel({ origin, live: 'idle' }, 'Deploy thread')
  return <span data-testid="label">{label}</span>
}

function renderSlotSvg(origin: BotChatOrigin): string {
  const { container } = render(
    <TooltipProvider>
      <BotChatStatusSlot chat={{ origin, live: 'idle' }} />
    </TooltipProvider>
  )
  const svg = container.querySelector('svg')
  expect(svg).not.toBeNull()
  return svg!.outerHTML
}

describe('BotChatOriginIcon unknown origin fallback', () => {
  it('renders the generic side-chat icon and label for unknown or prototype origins without throwing', () => {
    const sideSvg = renderSlotSvg('side')
    cleanup()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer host's future origin value.
    const unknownOrigin = 'whatsapp' as BotChatOrigin
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guard against Object.prototype keys.
    const protoOrigin = 'toString' as BotChatOrigin

    expect(renderSlotSvg(unknownOrigin)).toBe(sideSvg)
    cleanup()
    expect(renderSlotSvg(protoOrigin)).toBe(sideSvg)
    cleanup()

    const { getByTestId } = render(<LabelProbe origin={unknownOrigin} />)
    expect(getByTestId('label').textContent).toBe('Deploy thread · Side chat')
  })
})
