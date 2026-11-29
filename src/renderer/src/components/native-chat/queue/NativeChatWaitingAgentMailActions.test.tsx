// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createMembershipStore } from '../../../../../shared/collections/membership-store'
import {
  NativeChatWaitingAgentMailActions,
  NativeChatWaitingAgentMailContext,
  type NativeChatWaitingAgentMail
} from './NativeChatWaitingAgentMailActions'

afterEach(cleanup)

const actions: NativeChatWaitingAgentMail = {
  steer: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  edit: vi.fn(async () => {}),
  pending: () => null,
  isWorking: true,
  steerCancelsTurn: true,
  steerHeld: false,
  editable: createMembershipStore(() => false)
}

it('names waiting mail Steer Interrupt & send when the agent takes it only by cancelling its turn', () => {
  render(
    <TooltipProvider>
      <NativeChatWaitingAgentMailContext.Provider value={actions}>
        <NativeChatWaitingAgentMailActions queuedMessageId="mail" />
      </NativeChatWaitingAgentMailContext.Provider>
    </TooltipProvider>
  )
  expect(screen.queryByRole('button', { name: 'Steer' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Interrupt & send' }))
  expect(actions.steer).toHaveBeenCalledWith('mail')
})
