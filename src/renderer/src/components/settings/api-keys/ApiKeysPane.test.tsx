// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiKeyEditResult, ApiKeyEntry } from '../../../../../shared/api-keys/api-keys-types'
import { ApiKeysPane } from './ApiKeysPane'

vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => false
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const type = (id: string, value: string): void => {
  const field = document.getElementById(id)
  if (!field) {
    throw new Error(`no field #${id}`)
  }
  fireEvent.change(field, { target: { value } })
}

const savedKey = (name: string): ApiKeyEntry => ({
  id: 'k1',
  name,
  service: 'First',
  allowedHosts: ['api.first.test'],
  attach: { kind: 'header', header: 'Authorization' },
  envAllowed: false,
  allowedMethods: ['GET'],
  dailyLimit: null,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  usage: null
})

// A save the user walked away from may finish after they opened the form again: it must not close
// that newer form and drop what they typed there.
it('keeps a newer form open when a save from a closed one finishes', async () => {
  let finishAdd: (result: ApiKeyEditResult) => void = () => {}
  const add = vi.fn(() => new Promise<ApiKeyEditResult>((resolve) => (finishAdd = resolve)))
  vi.stubGlobal('api', {
    apiKeys: {
      list: async () => ({ ok: true, value: [] }),
      add
    }
  })
  render(<ApiKeysPane />)

  fireEvent.click(await screen.findByRole('button', { name: 'Add key' }))
  type('api-key-name', 'FIRST_KEY')
  type('api-key-service', 'First')
  type('api-key-value', 'made-up-value-first-0001')
  type('api-key-hosts', 'api.first.test')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  // The save is still running when the form closes; otherwise there would be nothing to finish late.
  expect(add).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.getElementById('api-key-name')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Add key' }))
  type('api-key-name', 'SECOND_DRAFT')
  await act(async () => finishAdd({ ok: true, entry: savedKey('FIRST_KEY') }))

  const name = document.getElementById('api-key-name')
  expect(name instanceof HTMLInputElement && name.value).toBe('SECOND_DRAFT')
})

it('lets the user save again, and says so, when a save fails before Orca answers', async () => {
  const add = vi.fn(async (): Promise<ApiKeyEditResult> => {
    throw new Error('the app went away')
  })
  vi.stubGlobal('api', {
    apiKeys: {
      list: async () => ({ ok: true, value: [] }),
      add
    }
  })
  render(<ApiKeysPane />)

  fireEvent.click(await screen.findByRole('button', { name: 'Add key' }))
  type('api-key-name', 'FIRST_KEY')
  type('api-key-service', 'First')
  type('api-key-value', 'made-up-value-first-0002')
  type('api-key-hosts', 'api.first.test')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  expect(await screen.findByText('Could not save this key.')).toBeTruthy()
  expect(add).toHaveBeenCalledTimes(1)
  const save = screen.getByRole('button', { name: 'Save' })
  expect(save instanceof HTMLButtonElement && save.disabled).toBe(false)
})

it('keeps a key hidden when a reveal ends after the user hid it', async () => {
  const reveals: ((value: string) => void)[] = []
  vi.stubGlobal('api', {
    apiKeys: {
      list: async () => ({ ok: true, value: [savedKey('FIRST_KEY')] }),
      reveal: () => new Promise((resolve) => reveals.push((value) => resolve({ ok: true, value })))
    }
  })
  render(<ApiKeysPane />)

  // Two clicks before Touch ID answers start two reveals; the second one ends first.
  fireEvent.click(await screen.findByRole('button', { name: 'Show key' }))
  fireEvent.click(screen.getByRole('button', { name: 'Show key' }))
  expect(reveals).toHaveLength(2)
  await act(async () => reveals[1]('made-up-shown-value-0003'))
  expect(screen.getByText('made-up-shown-value-0003')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Hide key' }))
  await act(async () => reveals[0]('made-up-shown-value-0003'))

  expect(screen.queryByText('made-up-shown-value-0003')).toBeNull()
  expect(screen.getByRole('button', { name: 'Show key' })).toBeTruthy()
})
