// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ProjectsDirectorySetting } from './ProjectsDirectorySetting'

function setup(pickDirectory: () => Promise<string | null>) {
  vi.stubGlobal('api', {
    repos: { getDefaultCreateProjectParent: async () => '/home/u/orca' },
    shell: { pickDirectory }
  })
  const updateSettings = vi.fn()
  const view = render(
    <ProjectsDirectorySetting
      settings={{ ...getDefaultSettings('/home/u'), projectsDir: '/old' }}
      updateSettings={updateSettings}
    />
  )
  const input = screen.getByLabelText('Projects directory')
  const browse = screen.getByRole('button', { name: /Browse/ })
  return { input, browse, updateSettings, ...view }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ProjectsDirectorySetting', () => {
  it('identifies the computer that uses the default', () => {
    setup(async () => null)
    expect(screen.getByText(/Create project on this computer/)).toBeTruthy()
  })

  it('saves the typed path when the Browse picker is cancelled', async () => {
    const { input, browse, updateSettings } = setup(async () => null)
    input.focus()
    fireEvent.change(input, { target: { value: '/typed' } })
    fireEvent.pointerDown(browse, { button: 0 })
    fireEvent.blur(input)
    expect(updateSettings).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.pointerUp(browse)
      fireEvent.click(browse)
    })

    expect(updateSettings).toHaveBeenCalledWith({ projectsDir: '/typed' })
  })

  it('does not skip a later blur save after a Browse press on an unfocused field', () => {
    const { input, browse, updateSettings } = setup(async () => null)
    fireEvent.pointerDown(browse, { button: 0 })
    fireEvent.pointerUp(document.body)

    input.focus()
    fireEvent.change(input, { target: { value: '/later' } })
    fireEvent.blur(input)

    expect(updateSettings).toHaveBeenCalledWith({ projectsDir: '/later' })
  })

  it('saves the typed path when a Browse press is released outside the button', () => {
    const { input, browse, updateSettings } = setup(async () => null)
    input.focus()
    fireEvent.change(input, { target: { value: '/typed' } })
    fireEvent.pointerDown(browse, { button: 0 })
    fireEvent.blur(input)
    expect(updateSettings).not.toHaveBeenCalled()

    fireEvent.pointerUp(document.body)

    expect(updateSettings).toHaveBeenCalledWith({ projectsDir: '/typed' })
  })
})

it('keeps an edit made while a previous save is pending', () => {
  const { input, updateSettings, rerender } = setup(async () => null)
  fireEvent.change(input, { target: { value: '/a' } })
  fireEvent.blur(input)
  fireEvent.change(input, { target: { value: '/b' } })
  rerender(
    <ProjectsDirectorySetting
      settings={{ ...getDefaultSettings('/home/u'), projectsDir: '/a' }}
      updateSettings={updateSettings}
    />
  )
  fireEvent.blur(input)
  expect(updateSettings).toHaveBeenLastCalledWith({ projectsDir: '/b' })
})

it.each([true, false])('ends a Browse gesture on cancellation or unmount (cancel=%s)', (cancel) => {
  const { input, browse, updateSettings, unmount } = setup(async () => null)
  input.focus()
  fireEvent.change(input, { target: { value: '/typed' } })
  fireEvent.pointerDown(browse, { button: 0 })
  fireEvent.blur(input)
  if (cancel) {
    fireEvent.pointerCancel(browse)
    expect(updateSettings).toHaveBeenCalledWith({ projectsDir: '/typed' })
    fireEvent.change(input, { target: { value: '/later' } })
  }
  unmount()
  fireEvent.pointerUp(document.body)
  expect(updateSettings).toHaveBeenCalledTimes(cancel ? 1 : 0)
})
