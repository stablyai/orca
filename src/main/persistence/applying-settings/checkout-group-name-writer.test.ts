import { expect, it } from 'vitest'
import { fixture } from '../loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { ProfileStateWriterError } from '../profile-state/writer/profile-state-writer-errors'
import { createCheckoutGroupNameWriter } from './checkout-group-name-writer'

it.each(['known-failure', 'indeterminate'] as const)(
  'keeps a checkout group rename retryable without losing a concurrent edit (%s)',
  async (outcome) => {
    const { store, authority, readState } = await fixture()
    const save = createCheckoutGroupNameWriter(store)
    const first = { projectId: 'github:acme/widget', displayName: 'Public' }
    const second = { projectId: 'git:git.example.org/acme/widget', displayName: 'Internal' }
    const published: Record<string, string>[] = []
    store.onSettingsChanged(({ checkoutGroupDisplayNames }) => {
      if (checkoutGroupDisplayNames) {
        published.push(checkoutGroupDisplayNames)
      }
    })

    const gate = authority.pause()
    const failed = save(first)
    await gate.started.promise
    const other = save(second)
    gate.finish.reject(
      new ProfileStateWriterError('profile-state-write-failed', 'Save failed', outcome)
    )
    await expect(failed).rejects.toThrow('Save failed')
    await other
    expect(published).toEqual([{ 'git:git.example.org/acme/widget': 'Internal' }])
    expect(readState().settings.checkoutGroupDisplayNames).toEqual({
      'git:git.example.org/acme/widget': 'Internal'
    })

    await Promise.all([save(first), save({ ...second, displayName: '' })])
    expect(readState().settings.checkoutGroupDisplayNames).toEqual({
      'github:acme/widget': 'Public'
    })
  }
)
