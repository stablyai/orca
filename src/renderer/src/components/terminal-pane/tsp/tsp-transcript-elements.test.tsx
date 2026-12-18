// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import {
  renderLiveTspFixture,
  renderTspFixture,
  type TspFixtureNode
} from './tsp-static-document.test-fixture'
import { TSP_CONTROL_ELEMENTS } from './tsp-control-elements'
import { TSP_TRANSCRIPT_ELEMENTS } from './tsp-transcript-elements'
import { TSP_AGENTS_TREE, TSP_CHECKLIST_TREE } from './tsp-agent-fixture-trees'

const ELEMENTS = { ...TSP_TRANSCRIPT_ELEMENTS, ...TSP_CONTROL_ELEMENTS }

afterEach(cleanup)

function tool(props: Record<string, unknown>, children: TspFixtureNode[] = []): TspFixtureNode {
  return {
    id: 'call',
    k: 'tool',
    p: { name: 'bash', title: 'Bash', status: 'done', ...props },
    c: children
  }
}

const BODY: TspFixtureNode = { id: 'out', k: 'body-text', p: { text: 'tool output' } }
const SHELL_PROPS = {
  presentation: { rows: [{ id: 'r0', depth: 0, segments: [{ text: 'git status' }] }] }
}

describe('tool', () => {
  it('unfolds a collapsed call on a head click and reports the new state', () => {
    const view = renderTspFixture(
      tool({ collapsible: true, collapsed: true, preview: 'none' }, [BODY]),
      ELEMENTS
    )
    expect(screen.queryByText('tool output')).toBeNull()

    fireEvent.click(screen.getByRole('button', { expanded: false }))

    expect(view.events).toEqual([{ ev: 'toggle', id: 'call', collapsed: false }])
    expect(screen.getByText('tool output')).toBeTruthy()
  })

  it('keeps the tail of a folded body for a tail preview', () => {
    const view = renderTspFixture(
      tool({ collapsible: true, collapsed: true, preview: { tail: 4 } }, [BODY]),
      ELEMENTS
    )
    expect(view.container.querySelector('[data-tsp-clamp="tail"]')).not.toBeNull()
    expect(screen.getByText('tool output')).toBeTruthy()
  })

  it('sends head tools as actions and flags a non-zero exit', () => {
    const view = renderTspFixture(
      tool({ exit: 2, tools: [{ id: 'rerun', label: 'Rerun' }] }),
      ELEMENTS
    )
    fireEvent.click(screen.getByRole('button', { name: 'Rerun' }))
    expect(view.events).toEqual([{ ev: 'action', id: 'call', act: 'rerun' }])
    expect(screen.getByText('exit 2')).toBeTruthy()
  })

  it('counts a running call on from its age', () => {
    renderTspFixture(tool({ status: 'running', age: 65_000 }), ELEMENTS, {
      receivedAt: Date.now()
    })
    expect(screen.getByText('1m 05s')).toBeTruthy()
  })

  it('answers an approval ask with the chosen scope', () => {
    const view = renderTspFixture(
      tool({
        status: 'ask',
        ask: {
          text: 'Run it?',
          always: 'Always allow',
          scopes: ['once', { id: 'prefix', label: 'git push *' }],
          scope: 'once'
        }
      }),
      ELEMENTS
    )
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    fireEvent.click(screen.getByRole('radio', { name: 'git push *' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }))
    expect(view.events).toEqual([
      { ev: 'action', id: 'call', act: 'deny', value: 'once' },
      { ev: 'action', id: 'call', act: 'allow', value: 'prefix' },
      { ev: 'action', id: 'call', act: 'always', value: 'prefix' }
    ])
  })

  it('shows the command in the head only when no shell body draws it', () => {
    const shell: TspFixtureNode = {
      id: 'sh',
      k: 'shell',
      p: {
        presentation: {
          rows: [
            { id: 'r0', depth: 0, segments: [{ text: 'git ', style: 'cmd' }, { text: 'status' }] },
            {
              id: 'r1',
              depth: 1,
              state: 'fail',
              segments: [{ text: 'rm -rf build' }],
              effects: [{ kind: 'destructive', glyph: '!', label: 'deletes', why: 'rm -rf' }]
            }
          ]
        }
      }
    }
    const props = { command: 'git status', target: 'Checking tree', targetKind: 'text' }
    renderTspFixture(tool(props, [shell]), ELEMENTS)
    expect(screen.getByText('git status')).toBeTruthy()
    expect(screen.getByText('rm -rf build')).toBeTruthy()
    expect(screen.getByLabelText('Failed')).toBeTruthy()
    expect(screen.getByText('deletes')).toBeTruthy()
    expect(screen.getAllByText(/git/)).toHaveLength(1)
    cleanup()

    renderTspFixture(tool(props), ELEMENTS)
    expect(screen.getByTitle('git status').textContent).toBe('git status')
  })

  it('hides an ask choice the program sets to null', () => {
    renderTspFixture(tool({ status: 'ask', ask: { allow: null, deny: 'Cancel' } }), ELEMENTS)
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('drops a picked scope the program no longer offers', () => {
    const scopes = ['once', 'prefix']
    const view = renderLiveTspFixture(tool({ status: 'ask', ask: { scopes } }), ELEMENTS)
    fireEvent.click(screen.getByRole('radio', { name: 'prefix' }))
    view.frame([['set', 'call', { ask: { scopes: ['once', 'folder'] } }]])
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    view.frame([['set', 'call', { ask: { scopes: ['once', 'folder'], scope: 'folder' } }]])
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(view.events).toEqual([
      { ev: 'action', id: 'call', act: 'allow', value: 'once' },
      { ev: 'action', id: 'call', act: 'allow', value: 'folder' }
    ])
  })

  it('takes a later program fold over an older local toggle', () => {
    const view = renderLiveTspFixture(
      tool({ collapsible: true, collapsed: false, preview: 'none' }, [BODY]),
      ELEMENTS
    )
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    view.frame([['set', 'call', { collapsed: true }]])
    view.frame([['set', 'call', { collapsed: false }]])
    expect(screen.getByText('tool output')).toBeTruthy()
  })

  it('shows the head command again when the shell drawing it goes away', () => {
    const props = { command: 'git status', target: 'Checking tree', targetKind: 'text' }
    const view = renderLiveTspFixture(
      tool(props, [{ id: 'run', k: 'col', c: [{ id: 'sh', k: 'shell', p: SHELL_PROPS }] }]),
      ELEMENTS
    )
    expect(screen.queryByTitle('git status')).toBeNull()
    view.frame([['set', 'sh', { hidden: true }]])
    expect(screen.getByTitle('git status')).toBeTruthy()
    view.frame([['set', 'sh', { hidden: null }]])
    expect(screen.queryByTitle('git status')).toBeNull()
    view.frame([['del', 'sh']])
    expect(screen.getByTitle('git status')).toBeTruthy()
    cleanup()

    renderTspFixture(tool(props, [{ id: 'sh', k: 'shell', p: {} }]), ELEMENTS)
    expect(screen.getByTitle('git status')).toBeTruthy()
  })

  it('follows the write head in a folded streaming shell preview', () => {
    const rows = ['one', 'two', 'three', 'four', 'five'].map((text, index) => ({
      id: `r${index}`,
      depth: 0,
      segments: [{ text }]
    }))
    const shell = (stream: boolean): TspFixtureNode => ({
      id: 'sh',
      k: 'shell',
      p: { presentation: { rows }, stream, preview: { lines: 2 } }
    })
    const folded = { collapsible: true, collapsed: true, preview: 'children' }
    renderTspFixture(tool(folded, [shell(true)]), ELEMENTS)
    expect(screen.getByText('five')).toBeTruthy()
    expect(screen.queryByText('one')).toBeNull()
    cleanup()

    renderTspFixture(tool(folded, [shell(false)]), ELEMENTS)
    expect(screen.getByText('one')).toBeTruthy()
    expect(screen.queryByText('five')).toBeNull()
  })

  it('drops the ask once the program reports a decision', () => {
    renderTspFixture(tool({ ask: { text: 'Run it?' }, approved: 'session' }), ELEMENTS)
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(screen.getByText('Allowed for session')).toBeTruthy()
  })
})

describe('agent', () => {
  it('unfolds a collapsed subagent to its thread', () => {
    const view = renderTspFixture(TSP_AGENTS_TREE, ELEMENTS)
    expect(screen.queryByText('Report all call sites of `median`.')).toBeNull()
    expect(screen.getByText('grep')).toBeTruthy()
    expect(screen.getByText('Retry 2/3 in 8.0s')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /MedianAudit/ }))

    expect(view.events).toEqual([{ ev: 'toggle', id: 'agent-audit', collapsed: false }])
  })
})

describe('checklist', () => {
  it('toggles a phase by its id', () => {
    const view = renderTspFixture(TSP_CHECKLIST_TREE, ELEMENTS)
    expect(screen.queryByText('Add even-length median test')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Reproduce/ }))

    expect(view.events).toEqual([{ ev: 'toggle', id: 'todo', collapsed: false, key: 'p1' }])
    expect(screen.getByText('Add even-length median test')).toBeTruthy()
  })

  it('lists only open items as a reminder', () => {
    renderTspFixture(
      { ...TSP_CHECKLIST_TREE, p: { ...TSP_CHECKLIST_TREE.p, mode: 'reminder' } },
      ELEMENTS
    )
    expect(screen.queryByText('Handle empty input')).toBeNull()
    expect(screen.getByText('Report to the coordinator')).toBeTruthy()
  })
})
