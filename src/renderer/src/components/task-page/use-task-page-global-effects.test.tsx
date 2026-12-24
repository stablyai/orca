// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectDateCell, ProjectTextCell } from '../github-project/cells/ProjectCellValueEditors'
import { ProjectViewToolbar } from '../github-project/view/ProjectViewToolbar'
import { useTaskPageGlobalEffects } from './use-task-page-global-effects'

vi.mock('../github-project/picker/ProjectPicker', () => ({ default: () => null }))

const closeTaskPage = vi.fn()
const doFetch = vi.fn()
const onCommit = vi.fn()

function TasksEscapeOwner({ children }: { children: React.ReactNode }): React.JSX.Element {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields on the GitHub list.
  useTaskPageGlobalEffects({
    activeModal: 'none',
    taskSource: 'github',
    taskSourceHostAvailability: [],
    runtimeTaskSourceHostIds: [],
    preflightStatusLoading: false,
    linearStatusReady: true,
    jiraStatusReady: true,
    refreshPreflightStatus: async () => {},
    closeTaskPage
  } as unknown as Parameters<typeof useTaskPageGlobalEffects>[0])
  return <div data-task-page="">{children}</div>
}

function renderFields(): void {
  render(
    <TasksEscapeOwner>
      <ProjectDateCell value="2026-01-10" editable label="Due" onCommit={onCommit} />
      <ProjectTextCell value="Old" editable label="Title" placeholder="Add" onCommit={onCommit} />
      <ProjectViewToolbar
        tableState={
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toolbar reads only these fields without a table.
          {
            activeProject: { owner: 'acme', ownerType: 'organization', number: 1 },
            viewId: 'view',
            currentProjectViewKey: 'acme/1/view',
            appliedQueryByView: {},
            setAppliedQueryByView: vi.fn(),
            loading: false,
            table: null,
            visibleTable: null,
            doFetch
          } as unknown as React.ComponentProps<typeof ProjectViewToolbar>['tableState']
        }
      />
      <input aria-label="plain" />
    </TasksEscapeOwner>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it.each([
  {
    name: 'date cell',
    find: () => screen.getByLabelText<HTMLInputElement>('Due'),
    value: '2026-01-10',
    edit: '2026-03-05',
    next: '2026-04-01',
    saved: onCommit
  },
  {
    name: 'search box',
    find: () => screen.getByPlaceholderText<HTMLInputElement>(/GitHub search/),
    value: '',
    edit: 'is:open',
    next: 'is:closed',
    saved: doFetch
  }
])('cancels the $name on Escape and keeps its next edit', ({ find, value, edit, next, saved }) => {
  renderFields()
  const input = find()
  input.focus()
  fireEvent.change(input, { target: { value: edit } })
  fireEvent.keyDown(input, { key: 'Escape' })

  expect(saved).not.toHaveBeenCalled()
  expect(input.value).toBe(value)
  expect(document.activeElement).not.toBe(input)

  input.focus()
  fireEvent.change(input, { target: { value: next } })
  fireEvent.blur(input)
  expect(saved).toHaveBeenCalledTimes(1)
  expect(saved.mock.calls[0]).toContain(next)
})

it('blurs a field that does not handle Escape and stays on Tasks', () => {
  renderFields()
  const input = screen.getByLabelText('plain')
  input.focus()
  const windowOwner = vi.fn((event: KeyboardEvent) => event.defaultPrevented)
  window.addEventListener('keydown', windowOwner, { once: true })
  fireEvent.keyDown(input, { key: 'Escape' })

  expect(windowOwner).toHaveReturnedWith(true)
  expect(document.activeElement).not.toBe(input)
  expect(closeTaskPage).not.toHaveBeenCalled()
})

it('cancels a text cell edit on Escape', () => {
  renderFields()
  fireEvent.click(screen.getByText('Old'))
  const input = screen.getByDisplayValue('Old')
  fireEvent.change(input, { target: { value: 'New' } })
  fireEvent.keyDown(input, { key: 'Escape' })

  expect(onCommit).not.toHaveBeenCalled()
  expect(screen.getByText('Old')).toBeTruthy()
})
