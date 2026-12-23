// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { WorkspacePort } from '../../../../../../shared/workspace/ports/workspace-ports'
import { HoverCardPortLine } from './HoverCardPortLine'
import { HoverCardReferenceLine } from './HoverCardReferenceLine'
import { getHoverReferences } from './hover-references'

afterEach(cleanup)

function renderIssue(cardTitle: string): string {
  const [reference] = getHoverReferences(
    {
      review: null,
      issue: null,
      linearIssue: {
        identifier: 'ENG-1',
        title: 'Release',
        url: 'https://linear.app/a/issue/ENG-1'
      },
      showAttachmentCollection: false
    },
    { cardTitle, hostOff: false, t: translate }
  )
  return (
    render(
      <TooltipProvider>
        <HoverCardReferenceLine {...reference} actions={null} onOpenLink={vi.fn()} />
      </TooltipProvider>
    ).container.textContent ?? ''
  )
}

it('names a link by kind, number and title, whether or not the card title repeats it', () => {
  renderIssue('Something else')
  expect(screen.getByRole('link', { name: 'Issue ENG-1, Release' })).toBeTruthy()
  cleanup()
  // The number and the provider stay apart when the title is left out.
  expect(renderIssue('Release')).toBe('Issue ENG-1· Linear')
  expect(screen.getByRole('link', { name: 'Issue ENG-1, Release' })).toBeTruthy()
})

it('names the port that each Stop would stop', () => {
  const port = (number: number): WorkspacePort => ({
    id: String(number),
    bindHost: '127.0.0.1',
    connectHost: 'localhost',
    port: number,
    pid: number,
    processName: 'vite',
    protocol: 'http',
    kind: 'workspace',
    owner: { worktreeId: 'w', repoId: 'r', displayName: 'w', path: '/w', confidence: 'cwd' }
  })
  render(
    <TooltipProvider>
      <HoverCardPortLine port={port(5173)} runtimeTarget={{ kind: 'local' }} />
      <HoverCardPortLine port={port(8787)} runtimeTarget={{ kind: 'local' }} />
    </TooltipProvider>
  )
  expect(screen.getByRole('button', { name: 'Stop localhost:5173' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Stop localhost:8787' })).toBeTruthy()
})
