// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAddRepoHostedController } from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'
import { useComposerHostedAddProject } from './use-composer-hosted-add-project'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
})

it.each([
  { flow: 'dialog', claimed: true, fallback: false },
  { flow: 'pick with review', claimed: true, fallback: false },
  { flow: 'direct pick', claimed: true, fallback: true },
  { flow: 'direct pick', claimed: false, fallback: true }
])(
  'selects the project and respects focus ownership after a $flow (claimed=$claimed)',
  async ({ flow, claimed, fallback }) => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const name = document.body.appendChild(document.createElement('input'))
    const newer = document.body.appendChild(document.createElement('input'))
    let selected: string | null = null
    const { result } = renderHook(() => {
      const composer = useComposerHostedAddProject({
        nameInputRef: { current: name },
        selectAddedProjectRepo: (id) => {
          selected = id
        },
        selectAddedProjectGroup: () => false
      })
      const hosted = useAddRepoHostedController(composer.addProjectController)
      return { ...composer, ...hosted }
    })
    act(() => {
      if (flow === 'dialog') {
        result.current.handleOpenAddProject()
      } else {
        result.current.handleOpenAddProjectEntryRequest({
          id: 1,
          kind: 'picked-local-paths',
          paths: ['project'],
          hostId: 'local'
        })
      }
    })
    const { addProjectController, finishProjectAdd } = result.current
    if (flow !== 'direct pick') {
      addProjectController.onDialogShown?.()
    }
    await act(async () => {
      await finishProjectAdd?.('repo', 'local_folder_picker')
    })
    expect(selected).toBe('repo')
    expect(vi.getTimerCount()).toBe(fallback ? 1 : 0)
    if (claimed) {
      newer.focus()
    }
    if (flow !== 'direct pick') {
      const canceled = new Event('close', { cancelable: true })
      canceled.preventDefault()
      addProjectController.onCloseAutoFocus?.(canceled)
    }
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(claimed ? newer : name)
  }
)
