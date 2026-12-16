// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { INBOX_ENTRIES, THREADS } from '../sidebar/activity-inbox-v1-data-fixture'
import { ActivityInboxEntryRow, type ActivityInboxEntry } from './activity-inbox-entries'

afterEach(() => {
  cleanup()
})

function renderRow(entry: ActivityInboxEntry): HTMLElement {
  const view = render(
    <TooltipProvider>
      <div role="list">
        <ActivityInboxEntryRow
          entry={entry}
          selected={false}
          onOpened={() => {}}
          onOpenThread={() => {}}
        />
      </div>
    </TooltipProvider>
  )
  return view.getByRole('listitem')
}

function agentEntry(responsePreview: string, base = THREADS[2]): ActivityInboxEntry {
  const thread = { ...base, responsePreview }
  return {
    kind: 'agent',
    key: thread.paneKey,
    at: thread.latestTimestamp,
    thread,
    ask: false,
    read: false,
    bot: null
  }
}

function itemEntry(gist: string): ActivityInboxEntry {
  const entry = INBOX_ENTRIES.find((candidate) => candidate.kind === 'item')
  if (entry?.kind !== 'item' || !entry.item.question) {
    throw new Error('fixture has no item asking a question')
  }
  return { ...entry, item: { ...entry.item, question: { ...entry.item.question, gist } } }
}

it('keeps glob stars in an agent preview line', () => {
  const line = 'Updated src/**/*.ts and **/*.js'
  expect(renderRow(agentEntry(line)).textContent).toContain(line)
})

it('drops bold markers from an agent preview line', () => {
  const row = renderRow(agentEntry('**bold**'))
  expect(row.textContent).toContain('bold')
  expect(row.textContent).not.toContain('**')
})

it('shows a waiting tool command verbatim, since the user is about to approve it', () => {
  const waiting = THREADS.find((candidate) => candidate.currentAgentState === 'waiting')
  if (!waiting) {
    throw new Error('fixture has no waiting thread')
  }
  const command = 'Bash: find . -name "*.md" -o -name "*.txt"'
  expect(renderRow(agentEntry(command, waiting)).textContent).toContain(command)
})

it('shows an item gist verbatim, since it is already plain text', () => {
  expect(renderRow(itemEntry('*flag*')).textContent).toContain('*flag*')
})
