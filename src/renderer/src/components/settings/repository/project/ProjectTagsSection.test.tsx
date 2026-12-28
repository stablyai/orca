// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../../../shared/project/project-types'
import { ProjectTagsSection } from './ProjectTagsSection'

afterEach(cleanup)

function project(tags?: string[]): Project {
  return {
    id: 'project-thesis',
    displayName: 'Thesis',
    badgeColor: '#000',
    sourceRepoIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...(tags ? { tags } : {})
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function addTagViaPopover(text: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
  const input = await screen.findByPlaceholderText('Type a tag and press Enter')
  fireEvent.change(input, { target: { value: text } })
  const item = await screen.findByText('Add')
  fireEvent.click(item)
}

describe('ProjectTagsSection', () => {
  it('builds a second removal on the first removal while its save is pending', async () => {
    const first = deferred<boolean>()
    const updateProject = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(true)
    render(
      <ProjectTagsSection
        project={project(['research', 'supervision'])}
        updateProject={updateProject}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove research' }))
    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(updateProject).toHaveBeenLastCalledWith('project-thesis', { tags: ['supervision'] })
    const secondRemove = screen.getByRole('button', { name: 'Remove supervision' })
    expect((secondRemove as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(secondRemove)
    expect(updateProject).toHaveBeenCalledTimes(1)

    first.resolve(true)
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Remove supervision' }) as HTMLButtonElement).disabled
      ).toBe(false)
    )
    // The project prop is still stale here; the second removal must use the confirmed list.
    fireEvent.click(screen.getByRole('button', { name: 'Remove supervision' }))
    expect(updateProject).toHaveBeenCalledTimes(2)
    expect(updateProject).toHaveBeenLastCalledWith('project-thesis', { tags: [] })
  })

  it('ignores a save that settles after the project changes', async () => {
    const first = deferred<boolean>()
    const updateProject = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(true)
    const { rerender } = render(
      <ProjectTagsSection
        project={project(['research', 'supervision'])}
        updateProject={updateProject}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove research' }))
    rerender(
      <ProjectTagsSection
        project={{ ...project(['backend', 'infra']), id: 'project-other' }}
        updateProject={updateProject}
      />
    )
    first.resolve(true)
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Remove infra' }) as HTMLButtonElement).disabled
      ).toBe(false)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove infra' }))
    expect(updateProject).toHaveBeenCalledTimes(2)
    expect(updateProject).toHaveBeenLastCalledWith('project-other', { tags: ['backend'] })
  })

  it('leaves the next project editable while the previous project saves', () => {
    const updateProject = vi.fn().mockImplementation(() => deferred<boolean>().promise)
    const { rerender } = render(
      <ProjectTagsSection project={project(['research'])} updateProject={updateProject} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove research' }))
    rerender(
      <ProjectTagsSection
        project={{ ...project(['backend']), id: 'project-other' }}
        updateProject={updateProject}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove backend' }))
    expect(updateProject).toHaveBeenLastCalledWith('project-other', { tags: [] })
  })

  it('shows newer stored tags that arrive while a save is pending', async () => {
    const first = deferred<boolean>()
    const updateProject = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(true)
    const { rerender } = render(
      <ProjectTagsSection
        project={project(['research', 'supervision'])}
        updateProject={updateProject}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove research' }))
    rerender(
      <ProjectTagsSection
        project={project(['supervision', 'urgent'])}
        updateProject={updateProject}
      />
    )
    first.resolve(true)
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Remove urgent' }) as HTMLButtonElement).disabled
      ).toBe(false)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove supervision' }))
    expect(updateProject).toHaveBeenLastCalledWith('project-thesis', { tags: ['urgent'] })
  })

  it('keeps the draft and shows an error when adding a tag fails', async () => {
    const updateProject = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<ProjectTagsSection project={project()} updateProject={updateProject} />)
    await addTagViaPopover('Research')
    await screen.findByRole('alert')
    expect(screen.getByRole('alert').textContent).toContain('Could not save tags')
    const input = screen.getByPlaceholderText('Type a tag and press Enter') as HTMLInputElement
    expect(input.value).toBe('Research')

    fireEvent.click(screen.getByText('Add'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(updateProject).toHaveBeenCalledTimes(2)
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('Type a tag and press Enter')).toBeNull()
    )
  })

  it('shows an error when adding a tag rejects', async () => {
    const updateProject = vi.fn().mockRejectedValue(new Error('offline'))
    render(<ProjectTagsSection project={project()} updateProject={updateProject} />)
    await addTagViaPopover('Research')
    await screen.findByRole('alert')
    expect(
      (screen.getByPlaceholderText('Type a tag and press Enter') as HTMLInputElement).value
    ).toBe('Research')
  })

  it('shows an error and keeps the tag when removal fails', async () => {
    const updateProject = vi.fn().mockResolvedValue(false)
    render(<ProjectTagsSection project={project(['research'])} updateProject={updateProject} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove research' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: 'Remove research' })).toBeTruthy()
  })
})
