// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { BotWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import { BotBatchWindowMenuItems } from './BotBatchWindowMenuItems'

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenuItem: ({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) => (
    <button onClick={onSelect}>{children}</button>
  ),
  ContextMenuSeparator: () => null,
  ContextMenuSub: () => null,
  ContextMenuSubContent: () => null,
  ContextMenuSubTrigger: () => null
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('releases only the selected bots, so one that just arrived in their window stays', () => {
  const requests: unknown[] = []
  vi.stubGlobal('api', {
    ownership: { windowKey: 'main', windowKind: 'main' },
    runtime: {
      call: async (request: unknown) => {
        requests.push(request)
        return { ok: true, result: { ok: true } }
      }
    }
  })
  const selected: BotWindowClaim[] = ['a', 'b'].map((id) => ({
    kind: 'bot',
    hostId: LOCAL_EXECUTION_HOST_ID,
    homeWorkspaceKey: `folder:${id}`,
    botId: id
  }))
  render(
    <BotBatchWindowMenuItems
      snapshot={{ claims: [{ windowKey: 'win-2', claims: selected }], ownerByWorkspace: {} }}
      eligibleBotClaims={selected}
      eligibleGroupCount={0}
      poppedDirectClaims={selected}
      allEligiblePopped
      soleTargetWindowKey="win-2"
      moveDestinations={[]}
    />
  )
  fireEvent.click(screen.getByText('Move to Main Window'))
  expect(requests).toEqual([
    expect.objectContaining({
      method: 'window.release',
      params: { items: selected, sourceWindowKey: 'win-2' }
    })
  ])
})
